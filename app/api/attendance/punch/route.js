import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { checkAuth } from '../../utils/storageManager.js';
import { logSecurityEvent } from '../../utils/securityLogger.js';
import { getIstTimeInfo, formatLocalDate, getMinutesBetween } from '../../utils/istDate.js';
import { isIosDisabled, isIosRequest, getIosMaintenanceMessage } from '../../../utils/iosBlocker.js';
import { FULL_DAY_MIN_MINUTES, resolvePunchInStatus, resolvePunchOutStatus, notifyIncompleteWorkingHours, notifyMissedPunchOutAbsent } from '../../utils/attendanceStatusHelper.js';

// In-memory concurrency locks per employee ID to block double-clicks & duplicate browser tab hits
const activeLocks = new Set();

// Office Geolocation Settings (Flymedia Technology Ludhiana, Punjab, India)
const OFFICE_LAT = parseFloat(process.env.OFFICE_LAT || '30.8795221');
const OFFICE_LNG = parseFloat(process.env.OFFICE_LNG || '75.820214');
const OFFICE_RADIUS = parseFloat(process.env.OFFICE_RADIUS_METERS || '100'); // 100 meters

function getHaversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Radius of Earth in meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = 
    Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
    Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c; // meters
}

async function autoClosePreviousOpenSessions(connection, employeeId, todayStr) {
  const missedAbsentAlerts = [];
  try {
    const [openRows] = await connection.execute(
      `SELECT * FROM attendance_records 
       WHERE employeeId = ? AND punchOutTime IS NULL AND date < ? 
       ORDER BY punchInTime ASC FOR UPDATE`,
      [employeeId, todayStr]
    );

    for (const record of openRows) {
      const recordDateStr = record.date;
      // Close at 9:00 PM IST of that record date
      const autoPunchOutIso = `${recordDateStr}T21:00:00+05:30`;

      // If this is an Absent/Leave record or has no valid punchInTime, close it safely with 0 minutes
      if (!record.punchInTime || record.punchInTime.trim() === '' || record.status === 'Absent' || record.status === 'On Leave') {
        await connection.execute(
          `UPDATE attendance_records SET 
            punchOutTime = ?, 
            totalWorkMinutes = 0, 
            totalBreakMinutes = 0, 
            netWorkMinutes = 0, 
            breakStatus = 'Completed' 
           WHERE id = ?`,
          [autoPunchOutIso, record.id]
        );
        continue;
      }

      // Close open break if any
      await connection.execute(
        `UPDATE attendance_breaks SET endTime = ? WHERE attendanceId = ? AND endTime IS NULL`,
        [autoPunchOutIso, record.id]
      );

      // Calculate break minutes
      const [breakRows] = await connection.execute(
        `SELECT startTime, endTime FROM attendance_breaks WHERE attendanceId = ?`,
        [record.id]
      );

      let totalBreakMins = 0;
      for (const b of breakRows) {
        if (b.startTime && b.endTime) {
          totalBreakMins += getMinutesBetween(b.startTime, b.endTime);
        }
      }

      const totalWorkMins = getMinutesBetween(record.punchInTime, autoPunchOutIso);
      const netWorkMins = Math.max(0, totalWorkMins - totalBreakMins);

      let finalStatus = record.status;
      if (finalStatus === 'Present' || finalStatus === 'Late' || !finalStatus) {
        finalStatus = 'Absent';
      }

      const [updateRes] = await connection.execute(
        `UPDATE attendance_records SET 
          punchOutTime = ?, 
          totalWorkMinutes = ?, 
          totalBreakMinutes = ?, 
          netWorkMinutes = ?, 
          status = ?, 
          breakStatus = 'Completed',
          remarks = COALESCE(CONCAT(remarks, ' | Missed Punch-Out by 09:00 PM (Marked Absent)'), 'Missed Punch-Out by 09:00 PM (Marked Absent)')
         WHERE id = ? AND punchOutTime IS NULL`,
        [autoPunchOutIso, totalWorkMins, totalBreakMins, netWorkMins, finalStatus, record.id]
      );

      if (updateRes?.affectedRows > 0 && finalStatus === 'Absent') {
        missedAbsentAlerts.push({
          employeeId: record.employeeId,
          employeeName: record.employeeName,
          dateStr: record.date,
          punchInTime: record.punchInTime,
          punchOutTime: autoPunchOutIso,
          netWorkMinutes: netWorkMins,
          totalBreakMinutes: totalBreakMins
        });
      }
    }
  } catch (err) {
    console.error('Error auto closing previous sessions during punch:', err);
  }
  return missedAbsentAlerts;
}

function dispatchMissedAbsentAlerts(pool, alerts) {
  for (const alertData of alerts || []) {
    notifyMissedPunchOutAbsent({ pool, ...alertData }).catch((mailErr) =>
      console.warn('[API /attendance/punch] Missed punch-out Absent email error:', mailErr)
    );
  }
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return NextResponse.json({ success: false, message: 'Invalid JSON payload' }, { status: 400 });
  }

  // iOS Maintenance Kill Switch Check
  if (await isIosDisabled() && isIosRequest(request, body)) {
    return NextResponse.json({
      success: false,
      message: getIosMaintenanceMessage()
    }, { status: 403 });
  }

  const { employeeId, employeeName, action, breakType, remarks, latitude, longitude } = body;

  if (!employeeId || !action) {
    return NextResponse.json({ success: false, message: 'employeeId and action are required' }, { status: 400 });
  }

  const ipAddressRaw = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '127.0.0.1';
  let clientIp = ipAddressRaw.split(',')[0].trim();
  
  // Normalize IPv4-mapped IPv6 addresses
  if (clientIp.startsWith('::ffff:')) {
    clientIp = clientIp.replace('::ffff:', '');
  }
  
  const officeIpsEnv = process.env.OFFICE_IPS || '127.0.0.1,::1';
  const officeIps = officeIpsEnv.split(',').map(ip => ip.trim());
  
  // Also check common private network prefixes in case LAN uses a different subnet
  const isPrivateSubnet = clientIp.startsWith('192.168.') || clientIp.startsWith('10.') || clientIp.startsWith('172.');
  const isOfficeIp = officeIps.some(allowed => allowed === '*' || allowed.toLowerCase() === 'any' || allowed === clientIp || (allowed.endsWith('*') && clientIp.startsWith(allowed.slice(0, -1)))) || isPrivateSubnet;

  // Location validation for punch in & punch out (strict 100 meters area of company)
  if (action === 'PUNCH_IN' || action === 'PUNCH_OUT') {
    const isPunchOut = action === 'PUNCH_OUT';
    const actionLabel = isPunchOut ? 'Punch-out' : 'Punch-in';

    const hasCoordinates =
      latitude !== undefined &&
      longitude !== undefined &&
      latitude !== null &&
      longitude !== null &&
      String(latitude).trim() !== '' &&
      String(longitude).trim() !== '' &&
      !isNaN(parseFloat(latitude)) &&
      !isNaN(parseFloat(longitude));

    if (hasCoordinates) {
      const distance = getHaversineDistance(
        parseFloat(latitude),
        parseFloat(longitude),
        OFFICE_LAT,
        OFFICE_LNG
      );

      if (distance > OFFICE_RADIUS) {
        const metersAway = Math.round(distance);
        return NextResponse.json({
          success: false,
          errorType: 'GEOFENCE_RESTRICTED',
          distance: metersAway,
          allowedRadius: OFFICE_RADIUS,
          message: `${actionLabel} rejected. You can only ${isPunchOut ? 'punch out' : 'punch in'} within 100 meters of the company area. You are currently ${metersAway} meters away.`
        }, { status: 400 });
      }
    } else {
      if (!isOfficeIp) {
        return NextResponse.json({
          success: false,
          errorType: 'LOCATION_REQUIRED',
          message: `Location access is required to ${isPunchOut ? 'punch out' : 'punch in'}. Please enable GPS/Location access on your device or connect to the office network to verify you are within 100 meters of the office.`
        }, { status: 400 });
      }
    }
  }

  // Lock per employee ID to handle concurrency
  if (activeLocks.has(employeeId)) {
    return NextResponse.json({ success: false, message: 'Another request is currently processing for this account. Please wait.' }, { status: 429 });
  }

  activeLocks.add(employeeId);

  const pool = getPool();
  let connection;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const { dateStr, timeIso, isLate: punchInIsLate, isHalfDayArrival: punchInIsHalfDay, isEarlyHalfDayPunchOut } = getIstTimeInfo();
    const nowIso = timeIso;
    const todayStr = dateStr;

    // Extract Client IP address & User Agent
    const ipAddress = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '127.0.0.1';
    const deviceInfo = request.headers.get('user-agent') || 'Unknown Browser';

    // Auto-close any forgotten open sessions from previous days before processing punch actions
    const missedAbsentAlerts = await autoClosePreviousOpenSessions(connection, employeeId, todayStr);

    // 1. Fetch any open or today's attendance record
    const [existingRows] = await connection.execute(
      `SELECT * FROM attendance_records WHERE employeeId = ? AND (date = ? OR (punchOutTime IS NULL AND date <= ?)) ORDER BY punchInTime DESC LIMIT 1 FOR UPDATE`,
      [employeeId, todayStr, todayStr]
    );

    const activeRecord = existingRows.length > 0 ? existingRows[0] : null;

    if (action === 'PUNCH_IN') {

      if (activeRecord) {
        if (!activeRecord.punchOutTime) {
          await connection.rollback();
          return NextResponse.json({ success: false, message: 'You are already punched in!' }, { status: 400 });
        }
        if (activeRecord.date === todayStr) {
          await connection.rollback();
          return NextResponse.json({ success: false, message: 'You have already completed attendance for today!' }, { status: 400 });
        }
      }

      // Check arrival status: <= 09:40 AM -> Present | 09:41 AM - 01:30 PM -> Late | > 01:30 PM -> Half Day
      const status = resolvePunchInStatus({ isLate: punchInIsLate, isHalfDayArrival: punchInIsHalfDay });

      const recordId = `att_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

      await connection.execute(
        `INSERT INTO attendance_records 
         (id, employeeId, employeeName, date, punchInTime, status, ipAddress, deviceInfo, remarks, breakStatus, punchInLatitude, punchInLongitude)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          recordId,
          employeeId,
          employeeName || 'Employee',
          todayStr,
          nowIso,
          status,
          ipAddress.split(',')[0].trim(),
          deviceInfo.substring(0, 255),
          remarks || null,
          'None',
          latitude ? parseFloat(latitude) : null,
          longitude ? parseFloat(longitude) : null
        ]
      );

      await connection.commit();
      dispatchMissedAbsentAlerts(pool, missedAbsentAlerts);

      try {
        const browserUser = await checkAuth(request);
        const isProxy = browserUser && browserUser.id !== employeeId;
        await logSecurityEvent({
          request,
          action: 'ATTENDANCE_PUNCH_IN',
          category: 'EMPLOYEE_REQUEST',
          status: isProxy ? 'WARNING' : 'SUCCESS',
          user: browserUser,
          targetUser: { id: employeeId, name: employeeName },
          details: {
            recordId,
            status,
            latitude,
            longitude,
            submittedBy: browserUser ? `${browserUser.name} (${browserUser.role || 'User'})` : 'Browser Session',
            targetEmployee: `${employeeName} (${employeeId})`,
            isProxySubmission: isProxy,
            note: isProxy ? `⚠️ Proxy Punch: Punch in submitted by ${browserUser?.name} (${browserUser?.id}) for ${employeeName} (${employeeId}).` : 'Self punch in.'
          }
        });
      } catch (auditErr) {
        console.warn('Audit log error on punch in:', auditErr);
      }

      return NextResponse.json({
        success: true,
        message: `Punched in successfully as ${status}!`,
        recordId,
        punchInTime: nowIso,
        status
      });
    }

    // Actions below require an open active punch-in session
    if (!activeRecord || activeRecord.punchOutTime) {
      await connection.rollback();
      return NextResponse.json({ success: false, message: 'No active punch-in session found. Please punch in first.' }, { status: 400 });
    }

    if (action === 'START_BREAK') {
      if (activeRecord.breakStatus === 'On Break') {
        await connection.rollback();
        return NextResponse.json({ success: false, message: 'A break is already active! Please end it first.' }, { status: 400 });
      }

      const breakId = `brk_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const selectedType = breakType || 'Tea Break';

      await connection.execute(
        `INSERT INTO attendance_breaks (id, attendanceId, employeeId, breakType, startTime) VALUES (?, ?, ?, ?, ?)`,
        [breakId, activeRecord.id, employeeId, selectedType, nowIso]
      );

      await connection.execute(
        `UPDATE attendance_records SET breakStatus = 'On Break' WHERE id = ?`,
        [activeRecord.id]
      );

      await connection.commit();
      dispatchMissedAbsentAlerts(pool, missedAbsentAlerts);
      return NextResponse.json({
        success: true,
        message: `Started ${selectedType}!`,
        breakId,
        startTime: nowIso
      });
    }

    if (action === 'END_BREAK') {
      if (activeRecord.breakStatus !== 'On Break') {
        await connection.rollback();
        return NextResponse.json({ success: false, message: 'No active break found to end.' }, { status: 400 });
      }

      // Find open break
      const [breakRows] = await connection.execute(
        `SELECT * FROM attendance_breaks WHERE attendanceId = ? AND endTime IS NULL ORDER BY startTime DESC LIMIT 1 FOR UPDATE`,
        [activeRecord.id]
      );

      if (breakRows.length === 0) {
        await connection.execute(`UPDATE attendance_records SET breakStatus = 'None' WHERE id = ?`, [activeRecord.id]);
        await connection.commit();
        dispatchMissedAbsentAlerts(pool, missedAbsentAlerts);
        return NextResponse.json({ success: true, message: 'Break status updated.' });
      }

      const openBreak = breakRows[0];
      const durationMins = getMinutesBetween(openBreak.startTime, nowIso);

      await connection.execute(
        `UPDATE attendance_breaks SET endTime = ?, durationMinutes = ? WHERE id = ?`,
        [nowIso, durationMins, openBreak.id]
      );

      // Re-sum total break minutes for this session
      const [sumRows] = await connection.execute(
        `SELECT SUM(durationMinutes) as totalMins FROM attendance_breaks WHERE attendanceId = ? AND endTime IS NOT NULL`,
        [activeRecord.id]
      );
      const totalBreakMins = parseInt(sumRows[0].totalMins || '0', 10);

      await connection.execute(
        `UPDATE attendance_records SET totalBreakMinutes = ?, breakStatus = 'None' WHERE id = ?`,
        [totalBreakMins, activeRecord.id]
      );

      await connection.commit();
      dispatchMissedAbsentAlerts(pool, missedAbsentAlerts);
      return NextResponse.json({
        success: true,
        message: `Ended break (${durationMins} mins)!`,
        durationMinutes: durationMins,
        totalBreakMinutes: totalBreakMins
      });
    }

    if (action === 'PUNCH_OUT') {
      let finalBreakMins = activeRecord.totalBreakMinutes || 0;

      // Auto-close active break if punch out is triggered while on break
      if (activeRecord.breakStatus === 'On Break') {
        const [breakRows] = await connection.execute(
          `SELECT * FROM attendance_breaks WHERE attendanceId = ? AND endTime IS NULL ORDER BY startTime DESC LIMIT 1 FOR UPDATE`,
          [activeRecord.id]
        );

        if (breakRows.length > 0) {
          const openBreak = breakRows[0];
          const durationMins = getMinutesBetween(openBreak.startTime, nowIso);

          await connection.execute(
            `UPDATE attendance_breaks SET endTime = ?, durationMinutes = ? WHERE id = ?`,
            [nowIso, durationMins, openBreak.id]
          );

          const [sumRows] = await connection.execute(
            `SELECT SUM(durationMinutes) as totalMins FROM attendance_breaks WHERE attendanceId = ? AND endTime IS NOT NULL`,
            [activeRecord.id]
          );
          finalBreakMins = parseInt(sumRows[0].totalMins || '0', 10);
        }
      }

      const totalWorkMins = getMinutesBetween(activeRecord.punchInTime, nowIso);
      const netWorkMins = Math.max(0, totalWorkMins - finalBreakMins);
      const { isHalfDayArrival } = activeRecord.punchInTime ? getIstTimeInfo(activeRecord.punchInTime) : { isHalfDayArrival: false };

      // Determine final status based on net work time, afternoon half-day arrival, and before-2PM punch-out
      const finalStatus = resolvePunchOutStatus(netWorkMins, { isHalfDayArrival, isEarlyHalfDayPunchOut });

      await connection.execute(
        `UPDATE attendance_records SET 
          punchOutTime = ?, 
          totalWorkMinutes = ?, 
          totalBreakMinutes = ?, 
          netWorkMinutes = ?, 
          status = ?, 
          breakStatus = 'Completed',
          punchOutLatitude = ?,
          punchOutLongitude = ?
         WHERE id = ?`,
        [
          nowIso,
          totalWorkMins,
          finalBreakMins,
          netWorkMins,
          finalStatus,
          latitude ? parseFloat(latitude) : null,
          longitude ? parseFloat(longitude) : null,
          activeRecord.id
        ]
      );

      await connection.commit();
      dispatchMissedAbsentAlerts(pool, missedAbsentAlerts);

      if (netWorkMins < FULL_DAY_MIN_MINUTES) {
        notifyIncompleteWorkingHours({
          pool,
          employeeId,
          employeeName: employeeName || activeRecord.employeeName,
          dateStr: activeRecord.date || todayStr,
          punchInTime: activeRecord.punchInTime,
          punchOutTime: nowIso,
          netWorkMinutes: netWorkMins,
          totalBreakMinutes: finalBreakMins,
          status: finalStatus,
          source: 'Web / Mobile Portal'
        }).catch((mailErr) => console.warn('Incomplete hours mail error:', mailErr));
      }

      try {
        const browserUser = await checkAuth(request);
        const isProxy = browserUser && browserUser.id !== employeeId;
        await logSecurityEvent({
          request,
          action: 'ATTENDANCE_PUNCH_OUT',
          category: 'EMPLOYEE_REQUEST',
          status: isProxy ? 'WARNING' : 'SUCCESS',
          user: browserUser,
          targetUser: { id: employeeId, name: employeeName },
          details: {
            recordId: activeRecord.id,
            status: finalStatus,
            totalWorkMins,
            netWorkMins,
            submittedBy: browserUser ? `${browserUser.name} (${browserUser.role || 'User'})` : 'Browser Session',
            targetEmployee: `${employeeName} (${employeeId})`,
            isProxySubmission: isProxy,
            note: isProxy ? `⚠️ Proxy Punch Out: Punch out submitted by ${browserUser?.name} (${browserUser?.id}) for ${employeeName} (${employeeId}).` : 'Self punch out.'
          }
        });
      } catch (auditErr) {
        console.warn('Audit log error on punch out:', auditErr);
      }

      const hours = (netWorkMins / 60).toFixed(1);
      return NextResponse.json({
        success: true,
        message: `Punched out successfully! Net working hours: ${hours} hrs.`,
        punchOutTime: nowIso,
        netWorkMinutes: netWorkMins,
        status: finalStatus
      });
    }

    await connection.rollback();
    return NextResponse.json({ success: false, message: `Unknown action '${action}'` }, { status: 400 });

  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Attendance Punch API Error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Internal Server Error' }, { status: 500 });
  } finally {
    if (connection) connection.release();
    activeLocks.delete(employeeId);
  }
}
