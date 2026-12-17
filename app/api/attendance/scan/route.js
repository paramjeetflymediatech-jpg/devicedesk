import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { getClientIp, isAllowedOfficeIp, verifyKioskToken } from '../../utils/kioskSecurity.js';
import { getIstTimeInfo, parseIstMs, getMinutesBetween } from '../../utils/istDate.js';
import { FULL_DAY_MIN_MINUTES, resolvePunchInStatus, resolvePunchOutStatus, notifyIncompleteWorkingHours } from '../../utils/attendanceStatusHelper.js';

export async function POST(request) {
  // 1. Office IP Verification (if configured)
  const clientIp = getClientIp(request);
  const officeIpsEnv = process.env.KIOSK_OFFICE_IPS !== undefined
    ? process.env.KIOSK_OFFICE_IPS
    : (process.env.OFFICE_IPS || '');
  const trimmed = officeIpsEnv.trim().toLowerCase();
  const hasIpConfig = Boolean(trimmed && trimmed !== '*' && trimmed !== 'any' && trimmed !== 'all' && trimmed !== 'none');

  if (hasIpConfig && !isAllowedOfficeIp(clientIp)) {
    return NextResponse.json({
      success: false,
      errorType: 'IP_RESTRICTED',
      clientIp,
      message: `Access Denied: Attendance scanning is restricted to the office network (Your IP: ${clientIp}). Please connect to the office Wi-Fi.`
    }, { status: 403 });
  }

  // 2. Kiosk Authorized Device Token Verification (PIN Lock)
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return NextResponse.json({ success: false, message: 'Invalid JSON payload' }, { status: 400 });
  }

  const { identifier, source = 'QR_CARD', kioskToken } = body;
  const token = request.headers.get('x-kiosk-token') || kioskToken;

  // Only bypass token check if KIOSK_REQUIRE_PIN is explicitly set to 'false'
  if (process.env.KIOSK_REQUIRE_PIN !== 'false') {
    if (!verifyKioskToken(token)) {
      return NextResponse.json({
        success: false,
        errorType: 'KIOSK_LOCKED',
        isLocked: true,
        message: 'Unauthorized Terminal: Please enter the Admin Kiosk PIN on this device to unlock scanning.'
      }, { status: 401 });
    }
  }

  if (!identifier || typeof identifier !== 'string' || !identifier.trim()) {
    return NextResponse.json({ success: false, message: 'Card or QR code identifier is required' }, { status: 400 });
  }

  // Support clean extracted IDs if QR code contains a JSON payload like {"id": "emp_123"}
  let cleanId = identifier.trim();
  try {
    if (cleanId.startsWith('{') && cleanId.endsWith('}')) {
      const parsed = JSON.parse(cleanId);
      if (parsed.id || parsed.employeeId || parsed.biometricId) {
        cleanId = String(parsed.id || parsed.employeeId || parsed.biometricId).trim();
      }
    }
  } catch (e) {}

  const pool = getPool();
  let connection;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // 1. Find employee by employeeId OR biometric_id
    const [empRows] = await connection.execute(
      `SELECT id, name, role, department, avatarUrl, biometric_id, status 
       FROM employees 
       WHERE id = ? OR biometric_id = ? 
       LIMIT 1`,
      [cleanId, cleanId]
    );

    if (empRows.length === 0) {
      await connection.rollback();
      return NextResponse.json({ 
        success: false, 
        message: `Unrecognized card or QR code: "${cleanId}". Please register this ID in employee settings.` 
      }, { status: 404 });
    }

    const employee = empRows[0];
    if (employee.status && employee.status.toLowerCase() === 'suspended') {
      await connection.rollback();
      return NextResponse.json({ 
        success: false, 
        message: `Account is inactive/suspended for ${employee.name}. Please contact HR.` 
      }, { status: 403 });
    }

    const { dateStr, timeFormatted, timeIso, isLate: punchInIsLate, isHalfDayArrival: punchInIsHalfDay, isEarlyHalfDayPunchOut, epochMs: nowMs } = getIstTimeInfo();
    const nowIso = timeIso;
    const todayStr = dateStr;

    // 2. Fetch today's or any active open attendance record for this employee
    const [existingRows] = await connection.execute(
      `SELECT * FROM attendance_records 
       WHERE employeeId = ? AND (date = ? OR (punchOutTime IS NULL AND date <= ?)) 
       ORDER BY punchInTime DESC LIMIT 1 FOR UPDATE`,
      [employee.id, todayStr, todayStr]
    );

    const activeRecord = existingRows.length > 0 ? existingRows[0] : null;

    // Check if there is NO active session -> PUNCH IN
    if (!activeRecord || activeRecord.punchOutTime) {
      // Check if employee already completed full attendance today
      if (activeRecord && activeRecord.date === todayStr && activeRecord.punchOutTime) {
        await connection.rollback();
        return NextResponse.json({
          success: false,
          action: 'ALREADY_COMPLETED',
          employee: {
            id: employee.id,
            name: employee.name,
            avatarUrl: employee.avatarUrl,
            department: employee.department
          },
          message: `${employee.name} has already completed attendance for today!`
        }, { status: 400 });
      }

      // Check arrival status: <= 09:40 AM -> Present | 09:41 AM - 01:30 PM -> Late | > 01:30 PM -> Half Day
      const status = resolvePunchInStatus({ isLate: punchInIsLate, isHalfDayArrival: punchInIsHalfDay });

      const recordId = `att_qr_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;

      await connection.execute(
        `INSERT INTO attendance_records 
         (id, employeeId, employeeName, date, punchInTime, status, punchSource, deviceInfo, ipAddress)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          recordId,
          employee.id,
          employee.name,
          todayStr,
          nowIso,
          status,
          source,
          `Kiosk / ID Card Scanner (${source})`,
          clientIp
        ]
      );

      await connection.commit();

      return NextResponse.json({
        success: true,
        action: 'PUNCH_IN',
        employee: {
          id: employee.id,
          name: employee.name,
          avatarUrl: employee.avatarUrl,
          department: employee.department
        },
        time: timeFormatted,
        date: todayStr,
        status,
        message: `Welcome, ${employee.name}! Checked In at ${timeFormatted} (${status})`
      });
    }

    // Active session exists -> PUNCH OUT
    const punchInMs = parseIstMs(activeRecord.punchInTime);
    const elapsedSeconds = Math.max(0, Math.floor((nowMs - punchInMs) / 1000));

    // Anti-bounce: If scanned again within 90 seconds of punch in, ignore to prevent accidental double-taps
    if (elapsedSeconds < 90) {
      await connection.rollback();
      return NextResponse.json({
        success: true,
        action: 'ALREADY_PUNCHED',
        employee: {
          id: employee.id,
          name: employee.name,
          avatarUrl: employee.avatarUrl,
          department: employee.department
        },
        time: timeFormatted,
        message: `Already checked in! Please wait before scanning again.`
      });
    }

    // Auto-close open break if employee was on break when scanning out
    let finalBreakMins = activeRecord.totalBreakMinutes || 0;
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

    const finalStatus = resolvePunchOutStatus(netWorkMins, { isHalfDayArrival, isEarlyHalfDayPunchOut });

    const hours = Math.floor(netWorkMins / 60);
    const mins = netWorkMins % 60;
    const workFormatted = `${hours}h ${mins}m`;

    await connection.execute(
      `UPDATE attendance_records SET 
        punchOutTime = ?, 
        totalWorkMinutes = ?, 
        totalBreakMinutes = ?, 
        netWorkMinutes = ?, 
        status = ?, 
        breakStatus = 'Completed' 
       WHERE id = ?`,
      [nowIso, totalWorkMins, finalBreakMins, netWorkMins, finalStatus, activeRecord.id]
    );

    await connection.commit();

    if (netWorkMins < FULL_DAY_MIN_MINUTES) {
      notifyIncompleteWorkingHours({
        pool,
        employeeId: employee.id,
        employeeName: employee.name,
        dateStr: activeRecord.date || todayStr,
        punchInTime: activeRecord.punchInTime,
        punchOutTime: nowIso,
        netWorkMinutes: netWorkMins,
        totalBreakMinutes: finalBreakMins,
        status: finalStatus,
        source: `Kiosk / ID Card Scanner (${source})`
      }).catch((mailErr) => console.warn('Incomplete hours mail error on scan:', mailErr));
    }

    return NextResponse.json({
      success: true,
      action: 'PUNCH_OUT',
      employee: {
        id: employee.id,
        name: employee.name,
        avatarUrl: employee.avatarUrl,
        department: employee.department
      },
      time: timeFormatted,
      date: todayStr,
      workHours: workFormatted,
      status: finalStatus,
      message: `Goodbye, ${employee.name}! Checked Out at ${timeFormatted} (Worked: ${workFormatted})`
    });

  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Scan Attendance API Error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Server error' }, { status: 500 });
  } finally {
    if (connection) connection.release();
  }
}

