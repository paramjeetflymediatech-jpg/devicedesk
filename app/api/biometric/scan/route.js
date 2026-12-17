import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { authenticateBiometricDevice, getOrCreateTelemetry } from '../telemetry.js';
import { getIstTimeInfo, parseIstMs, getMinutesBetween, formatDurationMinutes } from '../../utils/istDate.js';
import { resolvePunchInStatus, resolvePunchOutStatus, notifyMissedPunchOutAbsent } from '../../utils/attendanceStatusHelper.js';

function firstNameOf(fullName) {
  return (fullName || 'Employee').trim().split(/\s+/)[0].slice(0, 14);
}

export async function POST(request) {
  let body = {};
  try {
    body = await request.json();
  } catch (e) {
    body = {};
  }

  // 1. Authenticate Hardware Terminal
  const auth = await authenticateBiometricDevice(request, body);
  if (!auth.authenticated) {
    return NextResponse.json(
      {
        status: 'UNAUTHORIZED',
        error: auth.error,
        display_line1: auth.display_line1,
        display_line2: auth.display_line2
      },
      { status: auth.status }
    );
  }

  const device = auth.device;
  const tele = getOrCreateTelemetry(device.device_id);
  tele.last_ping_ms = Date.now();

  const { fingerprint_slot, event_id, scanned_at } = body;
  if (fingerprint_slot === undefined || fingerprint_slot === null || isNaN(Number(fingerprint_slot))) {
    return NextResponse.json(
      {
        status: 'ERROR',
        error: 'Valid numeric fingerprint_slot is required.',
        display_line1: 'Invalid Scan',
        display_line2: 'No Slot ID'
      },
      { status: 400 }
    );
  }

  const slot = Number(fingerprint_slot);
  const safeEventId = event_id ? String(event_id).trim() : `${device.device_id}-${slot}-${Date.now()}`;
  const pool = getPool();

  // 2. Idempotency check
  const [existingLogs] = await pool.execute(
    'SELECT * FROM biometric_scan_logs WHERE event_id = ? LIMIT 1',
    [safeEventId]
  );
  if (existingLogs && existingLogs.length > 0) {
    const existing = existingLogs[0];
    return NextResponse.json({
      status: existing.action,
      duplicate: true,
      message: existing.message || 'Event already processed.',
      display_line1: 'Already Synced',
      display_line2: existing.action
    });
  }

  // 3. Lookup employee mapped to (device_id, fingerprint_slot)
  const [mappings] = await pool.execute(`
    SELECT fm.*, e.id as emp_id, e.name as emp_name, e.email as emp_email, 
           e.role as emp_role, e.department as emp_dept, e.status as emp_status
    FROM fingerprint_mappings fm
    JOIN employees e ON CONVERT(fm.employee_id USING utf8mb4) COLLATE utf8mb4_general_ci = CONVERT(e.id USING utf8mb4) COLLATE utf8mb4_general_ci
    WHERE fm.device_id = ? AND fm.fingerprint_slot = ? AND fm.is_active = 1
    LIMIT 1
  `, [device.device_id, slot]);

  // 4. Determine IST date and time info upfront
  const {
    dateStr,
    timeIso,
    timeFormatted,
    mysqlIstDateTime,
    isLate,
    isHalfDayArrival,
    isEarlyHalfDayPunchOut,
    epochMs: nowMs
  } = getIstTimeInfo();

  let mapping = mappings?.[0] || null;

  // Fallback: If not found in fingerprint_mappings, check employees.biometric_id directly!
  if (!mapping) {
    const [empBioRows] = await pool.execute(`
      SELECT e.id as emp_id, e.name as emp_name, e.email as emp_email, 
             e.role as emp_role, e.department as emp_dept, e.status as emp_status,
             e.biometric_id
      FROM employees e
      WHERE e.biometric_id = ? OR e.id = ?
      LIMIT 1
    `, [String(slot), String(slot)]);

    if (empBioRows && empBioRows.length > 0) {
      mapping = empBioRows[0];
      // Auto-heal / synchronize fingerprint_mappings so future lookups are immediate
      try {
        await pool.execute(`
          INSERT INTO fingerprint_mappings (employee_id, device_id, fingerprint_slot, is_active)
          VALUES (?, ?, ?, 1)
          ON DUPLICATE KEY UPDATE employee_id = VALUES(employee_id), is_active = 1
        `, [mapping.emp_id, device.device_id, slot]);
      } catch (e) {}
    }
  }

  if (!mapping) {
    await pool.execute(`
      INSERT INTO biometric_scan_logs (event_id, device_id, fingerprint_slot, employee_id, action, message, created_at)
      VALUES (?, ?, ?, NULL, 'REJECTED_UNKNOWN', ?, ?)
    `, [safeEventId, device.device_id, slot, `Unmapped fingerprint slot #${slot}`, mysqlIstDateTime]);

    tele.display_line1 = 'Unregistered';
    tele.display_line2 = `Slot #${slot}`;
    tele.last_event_type = 'REJECTED';

    return NextResponse.json(
      {
        status: 'REJECTED',
        error: `Fingerprint slot #${slot} is not assigned to any employee.`,
        display_line1: 'Unregistered',
        display_line2: `Slot #${slot}`
      },
      { status: 404 }
    );
  }
  const employeeId = mapping.emp_id;
  const employeeName = mapping.emp_name;
  const shortName = firstNameOf(employeeName);

  // 5. 30-second cooldown check (prevent accidental double door / sensor taps)
  const [recentScans] = await pool.execute(`
    SELECT id, created_at FROM biometric_scan_logs
    WHERE employee_id = ? AND action IN ('PUNCH_IN', 'PUNCH_OUT', 'LAB_IN', 'LAB_OUT')
    ORDER BY id DESC LIMIT 1
  `, [employeeId]);

  if (recentScans && recentScans.length > 0) {
    const lastScanMs = parseIstMs(recentScans[0].created_at);
    if (Math.abs(nowMs - lastScanMs) < 30000) {
      await pool.execute(`
        INSERT INTO biometric_scan_logs (event_id, device_id, fingerprint_slot, employee_id, action, message, created_at)
        VALUES (?, ?, ?, ?, 'COOLDOWN', 'Ignored duplicate scan within 30s cooldown', ?)
      `, [safeEventId, device.device_id, slot, employeeId, mysqlIstDateTime]);

      tele.display_line1 = shortName;
      tele.display_line2 = 'Wait 30s...';
      tele.last_event_type = 'COOLDOWN';

      return NextResponse.json({
        status: 'COOLDOWN',
        employee: { id: employeeId, name: employeeName, department: mapping.emp_dept },
        message: 'Scan ignored: please wait 30 seconds between scans.',
        display_line1: shortName,
        display_line2: 'Wait 30s...'
      });
    }
  }

  // 6. Auto-close any orphaned open biometric / attendance sessions from previous days (date < dateStr)
  try {
    await pool.execute(`
      UPDATE biometric_door_sessions
      SET out_time = CONCAT(attendance_date, ' 21:00:00'),
          duration_minutes = 0,
          status = 'AUTO_CLOSED'
      WHERE employee_id = ? AND status = 'INSIDE' AND out_time IS NULL AND attendance_date < ?
    `, [employeeId, dateStr]);

    await pool.execute(`
      UPDATE biometric_lab_attendance
      SET out_time = CONCAT(attendance_date, ' 21:00:00'),
          duration_minutes = 0,
          status = 'OUT_OF_LAB'
      WHERE employee_id = ? AND status = 'IN_LAB' AND out_time IS NULL AND attendance_date < ?
    `, [employeeId, dateStr]);

    const [staleOpenAtt] = await pool.execute(`
      SELECT * FROM attendance_records
      WHERE employeeId = ? AND punchOutTime IS NULL AND date < ?
      ORDER BY punchInTime ASC
    `, [employeeId, dateStr]);

    for (const staleRec of staleOpenAtt) {
      const autoOutIso = `${staleRec.date}T21:00:00+05:30`;
      if (!staleRec.punchInTime || staleRec.punchInTime.trim() === '' || staleRec.status === 'Absent' || staleRec.status === 'On Leave') {
        await pool.execute(
          `UPDATE attendance_records SET punchOutTime = ?, totalWorkMinutes = 0, totalBreakMinutes = 0, netWorkMinutes = 0, breakStatus = 'Completed' WHERE id = ?`,
          [autoOutIso, staleRec.id]
        );
        continue;
      }

      await pool.execute(
        `UPDATE attendance_breaks SET endTime = ? WHERE attendanceId = ? AND endTime IS NULL`,
        [autoOutIso, staleRec.id]
      );
      const [brkRows] = await pool.execute(
        `SELECT startTime, endTime FROM attendance_breaks WHERE attendanceId = ?`,
        [staleRec.id]
      );
      let staleBreakMins = 0;
      for (const b of brkRows) {
        if (b.startTime && b.endTime) {
          staleBreakMins += getMinutesBetween(b.startTime, b.endTime);
        }
      }
      const staleWorkMins = getMinutesBetween(staleRec.punchInTime, autoOutIso);
      const staleNetMins = Math.max(0, staleWorkMins - staleBreakMins);
      let staleStatus = staleRec.status;
      if (staleStatus === 'Present' || staleStatus === 'Late' || !staleStatus) {
        staleStatus = 'Absent';
      }
      const [updRes] = await pool.execute(
        `UPDATE attendance_records SET
          punchOutTime = ?,
          totalWorkMinutes = ?,
          totalBreakMinutes = ?,
          netWorkMinutes = ?,
          status = ?,
          breakStatus = 'Completed',
          remarks = COALESCE(CONCAT(remarks, ' | Missed Punch-Out by 09:00 PM (Marked Absent)'), 'Missed Punch-Out by 09:00 PM (Marked Absent)')
         WHERE id = ? AND punchOutTime IS NULL`,
        [autoOutIso, staleWorkMins, staleBreakMins, staleNetMins, staleStatus, staleRec.id]
      );
      if (updRes?.affectedRows > 0 && staleStatus === 'Absent') {
        notifyMissedPunchOutAbsent({
          pool,
          employeeId: staleRec.employeeId,
          employeeName: staleRec.employeeName,
          dateStr: staleRec.date,
          punchInTime: staleRec.punchInTime,
          punchOutTime: autoOutIso,
          netWorkMinutes: staleNetMins,
          totalBreakMinutes: staleBreakMins
        }).catch((mailErr) => console.warn('[BIOMETRIC SCAN] Missed punch-out Absent email error:', mailErr));
      }
    }
  } catch (autoCloseErr) {
    console.warn('[BIOMETRIC SCAN] Previous-day auto-close warning:', autoCloseErr.message);
  }

  // 7. Determine whether PUNCH IN or PUNCH OUT (strictly scoped to today: dateStr)
  const deviceInfo = `ESP32 (${device.device_id}) - Slot #${slot}`;

  // Check 1: What was the employee's last biometric action TODAY?
  const [lastScanRows] = await pool.execute(`
    SELECT action FROM biometric_scan_logs
    WHERE employee_id = ? AND action IN ('PUNCH_IN', 'PUNCH_OUT') AND LEFT(created_at, 10) = ?
    ORDER BY id DESC LIMIT 1
  `, [employeeId, dateStr]);
  const lastBiometricAction = lastScanRows.length > 0 ? lastScanRows[0].action : null;

  // Check 2: Active unclosed door / lab session TODAY
  const [openDoorTodayRows] = await pool.execute(`
    SELECT * FROM biometric_door_sessions
    WHERE employee_id = ? AND attendance_date = ? AND status = 'INSIDE' AND out_time IS NULL
    ORDER BY in_time DESC LIMIT 1
  `, [employeeId, dateStr]);
  const openDoorToday = openDoorTodayRows.length > 0 ? openDoorTodayRows[0] : null;

  const [openLabRows] = await pool.execute(`
    SELECT * FROM biometric_lab_attendance
    WHERE employee_id = ? AND attendance_date = ? AND status = 'IN_LAB' AND out_time IS NULL
    ORDER BY in_time DESC LIMIT 1
  `, [employeeId, dateStr]);
  const openLabSession = openLabRows.length > 0 ? openLabRows[0] : null;

  // Check 3: Active open attendance record in attendance_records TODAY
  const [openAttendanceRows] = await pool.execute(`
    SELECT * FROM attendance_records
    WHERE employeeId = ? 
      AND date = ?
      AND punchInTime IS NOT NULL 
      AND (punchOutTime IS NULL OR TRIM(punchOutTime) = '')
    ORDER BY punchInTime DESC LIMIT 1
  `, [employeeId, dateStr]);
  const openAttendanceRecord = openAttendanceRows.length > 0 ? openAttendanceRows[0] : null;

  // Check 4: Any attendance record for today (even if previously punched out)
  const [todayAttendanceRows] = await pool.execute(`
    SELECT * FROM attendance_records
    WHERE employeeId = ? AND date = ?
    ORDER BY punchInTime DESC LIMIT 1
  `, [employeeId, dateStr]);
  const todayRecord = todayAttendanceRows.length > 0 ? todayAttendanceRows[0] : null;

  // Smart Toggle Determination (strictly for today):
  const isPunchedIn = (lastBiometricAction === 'PUNCH_IN') || Boolean(openDoorToday) || Boolean(openLabSession) || Boolean(openAttendanceRecord);

  if (!isPunchedIn) {
    // -------------------------------------------------------------
    // PUNCH IN
    // -------------------------------------------------------------
    let attStatus = resolvePunchInStatus({ isLate, isHalfDayArrival });

    let attRecordId;
    if (todayRecord) {
      // Re-opening today's record (e.g. returning from break / re-entry): preserve original arrival status
      if (todayRecord.punchInTime) {
        const origArrival = getIstTimeInfo(todayRecord.punchInTime);
        attStatus = resolvePunchInStatus({ isLate: origArrival.isLate, isHalfDayArrival: origArrival.isHalfDayArrival });
      }
      attRecordId = todayRecord.id;
      await pool.execute(`
        UPDATE attendance_records
        SET punchOutTime = NULL,
            status = ?,
            punchSource = 'ESP32_BIOMETRIC',
            deviceInfo = ?,
            remarks = CONCAT(COALESCE(remarks, ''), ' | ESP32 Punch In at ', ?)
        WHERE id = ?
      `, [attStatus, deviceInfo, timeFormatted, attRecordId]);
    } else {
      // New attendance record for today
      attRecordId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      await pool.execute(`
        INSERT INTO attendance_records (
          id, employeeId, employeeName, date, punchInTime, punchOutTime, status,
          punchSource, deviceInfo, remarks, breakStatus
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'ESP32_BIOMETRIC', ?, ?, 'None')
      `, [
        attRecordId,
        employeeId,
        employeeName,
        dateStr,
        timeIso,
        attStatus,
        deviceInfo,
        `ESP32 Biometric Punch In at ${timeFormatted} (Slot #${slot})`
      ]);
    }

    // Count how many times this employee has punched IN today
    const [inCountRows] = await pool.execute(`
      SELECT COUNT(*) as cnt FROM biometric_room_attendance
      WHERE employee_id = ? AND attendance_date = ? AND punch_type = 'PUNCH_IN'
    `, [employeeId, dateStr]);
    const punchInNumber = (inCountRows[0]?.cnt || 0) + 1;
    const sessionId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // Insert into biometric_door_sessions with explicit IST datetime
    await pool.execute(`
      INSERT INTO biometric_door_sessions (
        session_id, employee_id, device_id, fingerprint_slot, attendance_date,
        in_time, status, session_number
      ) VALUES (?, ?, ?, ?, ?, ?, 'INSIDE', ?)
    `, [sessionId, employeeId, device.device_id, slot, dateStr, mysqlIstDateTime, punchInNumber]);

    // Insert into biometric_room_attendance with explicit IST datetime
    await pool.execute(`
      INSERT INTO biometric_room_attendance (
        employee_id, device_id, fingerprint_slot, attendance_date,
        punch_type, punch_time, punch_number, session_id
      ) VALUES (?, ?, ?, ?, 'PUNCH_IN', ?, ?, ?)
    `, [employeeId, device.device_id, slot, dateStr, mysqlIstDateTime, punchInNumber, sessionId]);

    // Close any previous unclosed lab session before starting new one
    await pool.execute(`
      UPDATE biometric_lab_attendance
      SET status = 'OUT_OF_LAB', out_time = ?
      WHERE employee_id = ? AND status = 'IN_LAB' AND out_time IS NULL
    `, [mysqlIstDateTime, employeeId]);

    // Insert into biometric_lab_attendance for IoT granular tracking
    await pool.execute(`
      INSERT INTO biometric_lab_attendance (
        employee_id, device_id, fingerprint_slot, attendance_date, in_time, status
      ) VALUES (?, ?, ?, ?, ?, 'IN_LAB')
    `, [employeeId, device.device_id, slot, dateStr, mysqlIstDateTime]);

    // Audit log
    await pool.execute(`
      INSERT INTO biometric_scan_logs (event_id, device_id, fingerprint_slot, employee_id, action, message, created_at)
      VALUES (?, ?, ?, ?, 'PUNCH_IN', ?, ?)
    `, [safeEventId, device.device_id, slot, employeeId, `${employeeName} entered room (Punch In #${punchInNumber}) via ${deviceInfo}`, mysqlIstDateTime]);

    const l1 = `${shortName} (Slot #${slot})`;
    const l2 = `IN #${punchInNumber} ${timeFormatted}`;
    tele.display_line1 = l1;
    tele.display_line2 = l2;
    tele.last_event_type = 'PUNCH_IN';

    return NextResponse.json({
      status: 'PUNCH_IN',
      action: 'PUNCH_IN',
      employee: {
        id: employeeId,
        name: employeeName,
        department: mapping.emp_dept,
        slot: slot,
        fingerprint_slot: slot,
        enrollment_id: slot
      },
      punch_time: timeIso,
      formatted_time: timeFormatted,
      punch_in_number: punchInNumber,
      fingerprint_slot: slot,
      attendance_id: attRecordId,
      session_id: sessionId,
      message: `${employeeName} (Slot #${slot}) entered room (Punch In #${punchInNumber})!`,
      display_line1: l1,
      display_line2: l2
    });

  } else {
    // -------------------------------------------------------------
    // PUNCH OUT
    // -------------------------------------------------------------
    // Find active open door session for today only
    const [openDoorRows] = await pool.execute(`
      SELECT * FROM biometric_door_sessions
      WHERE employee_id = ? AND attendance_date = ? AND status = 'INSIDE' AND out_time IS NULL
      ORDER BY in_time DESC LIMIT 1
    `, [employeeId, dateStr]);
    const activeDoor = openDoorRows[0] || null;

    // Count how many times this employee has punched OUT today
    const [outCountRows] = await pool.execute(`
      SELECT COUNT(*) as cnt FROM biometric_room_attendance
      WHERE employee_id = ? AND attendance_date = ? AND punch_type = 'PUNCH_OUT'
    `, [employeeId, dateStr]);
    const punchOutNumber = (outCountRows[0]?.cnt || 0) + 1;

    const punchOutMs = nowMs;
    const sessionInMs = activeDoor?.in_time 
      ? parseIstMs(activeDoor.in_time) 
      : (openAttendanceRecord?.punchInTime ? parseIstMs(openAttendanceRecord.punchInTime) : punchOutMs);
    const sessionDurationMins = getMinutesBetween(sessionInMs, punchOutMs);

    // Close current biometric_door_sessions record for today with explicit IST datetime
    await pool.execute(`
      UPDATE biometric_door_sessions
      SET out_time = ?, duration_minutes = ?, status = 'COMPLETED'
      WHERE employee_id = ? AND attendance_date = ? AND status = 'INSIDE' AND out_time IS NULL
    `, [mysqlIstDateTime, sessionDurationMins, employeeId, dateStr]);

    // Insert into biometric_room_attendance log with explicit IST datetime
    await pool.execute(`
      INSERT INTO biometric_room_attendance (
        employee_id, device_id, fingerprint_slot, attendance_date,
        punch_type, punch_time, punch_number, duration_minutes, session_id
      ) VALUES (?, ?, ?, ?, 'PUNCH_OUT', ?, ?, ?, ?)
    `, [employeeId, device.device_id, slot, dateStr, mysqlIstDateTime, punchOutNumber, sessionDurationMins, activeDoor?.session_id || null]);

    // Calculate cumulative full day inside-room minutes across all sessions today
    const [cumSessionRows] = await pool.execute(`
      SELECT SUM(COALESCE(duration_minutes, 0)) as totalInside
      FROM biometric_door_sessions
      WHERE employee_id = ? AND attendance_date = ? AND status = 'COMPLETED'
    `, [employeeId, dateStr]);
    const cumulativeInsideMinutes = Number(cumSessionRows[0]?.totalInside || sessionDurationMins);

    // Master attendance record calculation:
    // - Gross Shift Minutes: span from initial morning punch-in to this punch-out
    // - Outside Room (Breaks): gross span minus cumulative time inside room
    // - Net Work Minutes: cumulative productive time spent inside room
    const targetRecord = openAttendanceRecord || todayRecord;
    const initialPunchInMs = targetRecord?.punchInTime 
      ? parseIstMs(targetRecord.punchInTime) 
      : sessionInMs;
    const grossShiftMinutes = Math.max(cumulativeInsideMinutes, getMinutesBetween(initialPunchInMs, punchOutMs));
    const totalOutsideBreakMinutes = Math.max(0, grossShiftMinutes - cumulativeInsideMinutes);

    if (targetRecord) {
      const { isHalfDayArrival: initialHalfDay } = targetRecord.punchInTime
        ? getIstTimeInfo(targetRecord.punchInTime)
        : { isHalfDayArrival: false };
      const finalStatus = resolvePunchOutStatus(cumulativeInsideMinutes, {
        isHalfDayArrival: initialHalfDay,
        isEarlyHalfDayPunchOut
      });

      await pool.execute(`
        UPDATE attendance_records
        SET punchOutTime = ?, 
            totalWorkMinutes = ?, 
            totalBreakMinutes = ?,
            netWorkMinutes = ?,
            status = ?, 
            remarks = CONCAT(COALESCE(remarks, ''), ' | ESP32 Punch Out at ', ?)
        WHERE id = ?
      `, [timeIso, grossShiftMinutes, totalOutsideBreakMinutes, cumulativeInsideMinutes, finalStatus, timeFormatted, targetRecord.id]);
    }

    // Close biometric_lab_attendance session with explicit IST datetime
    await pool.execute(`
      UPDATE biometric_lab_attendance
      SET out_time = ?,
          duration_minutes = ?,
          status = 'OUT_OF_LAB'
      WHERE employee_id = ? AND status = 'IN_LAB' AND out_time IS NULL
    `, [mysqlIstDateTime, sessionDurationMins, employeeId]);

    // Audit log
    const sessionLabel = formatDurationMinutes(sessionDurationMins);
    const totalLabel = formatDurationMinutes(cumulativeInsideMinutes);

    await pool.execute(`
      INSERT INTO biometric_scan_logs (event_id, device_id, fingerprint_slot, employee_id, action, message, created_at)
      VALUES (?, ?, ?, ?, 'PUNCH_OUT', ?, ?)
    `, [safeEventId, device.device_id, slot, employeeId, `${employeeName} exited room (Punch Out #${punchOutNumber}) after ${sessionLabel} (Total today: ${totalLabel}) via ${deviceInfo}`, mysqlIstDateTime]);

    const l1 = `${shortName} (Slot #${slot})`;
    const l2 = `OUT #${punchOutNumber} (${sessionLabel})`;
    tele.display_line1 = l1;
    tele.display_line2 = l2;
    tele.last_event_type = 'PUNCH_OUT';

    return NextResponse.json({
      status: 'PUNCH_OUT',
      action: 'PUNCH_OUT',
      employee: {
        id: employeeId,
        name: employeeName,
        department: mapping.emp_dept,
        slot: slot,
        fingerprint_slot: slot,
        enrollment_id: slot
      },
      punch_time: timeIso,
      formatted_time: timeFormatted,
      punch_out_number: punchOutNumber,
      session_duration_minutes: sessionDurationMins,
      session_duration_label: sessionLabel,
      cumulative_inside_minutes: cumulativeInsideMinutes,
      cumulative_inside_label: totalLabel,
      gross_shift_minutes: grossShiftMinutes,
      outside_room_minutes: totalOutsideBreakMinutes,
      fingerprint_slot: slot,
      attendance_id: targetRecord?.id || null,
      session_id: activeDoor?.session_id || null,
      message: `${employeeName} (Slot #${slot}) exited room (Punch Out #${punchOutNumber}) after ${sessionLabel}! Total inside today: ${totalLabel}.`,
      display_line1: l1,
      display_line2: l2
    });
  }
}
