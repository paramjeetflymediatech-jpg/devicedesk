import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { formatLocalDate, getIstTimeInfo, getMinutesBetween } from '../../utils/istDate.js';
import { notifyMissedPunchOutAbsent } from '../../utils/attendanceStatusHelper.js';

async function autoClosePreviousOpenSessions(pool, employeeId, todayStr, isPast9Pm = false) {
  try {
    const comparator = isPast9Pm ? '<=' : '<';
    const [openRows] = await pool.query(
      `SELECT * FROM attendance_records 
       WHERE employeeId = ? AND punchOutTime IS NULL AND date ${comparator} ? 
       ORDER BY punchInTime ASC`,
      [employeeId, todayStr]
    );

    for (const record of openRows) {
      const recordDateStr = record.date;
      const autoPunchOutIso = `${recordDateStr}T21:00:00+05:30`;

      // If this is an Absent/Leave record or has no valid punchInTime, close it safely with 0 minutes
      if (!record.punchInTime || record.punchInTime.trim() === '' || record.status === 'Absent' || record.status === 'On Leave') {
        await pool.query(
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

      // Close any open break for this record
      await pool.query(
        `UPDATE attendance_breaks SET endTime = ? WHERE attendanceId = ? AND endTime IS NULL`,
        [autoPunchOutIso, record.id]
      );

      // Sum all break minutes for this record
      const [breakRows] = await pool.query(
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

      const [updateRes] = await pool.query(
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
        notifyMissedPunchOutAbsent({
          pool,
          employeeId: record.employeeId,
          employeeName: record.employeeName,
          dateStr: record.date,
          punchInTime: record.punchInTime,
          punchOutTime: autoPunchOutIso,
          netWorkMinutes: netWorkMins,
          totalBreakMinutes: totalBreakMins
        }).catch((mailErr) => console.warn('[API /attendance/status] Missed punch-out Absent email error:', mailErr));
      }
    }

    await pool.query(
      `UPDATE biometric_door_sessions
       SET out_time = CONCAT(attendance_date, ' 21:00:00'),
           duration_minutes = 0,
           status = 'AUTO_CLOSED'
       WHERE employee_id = ? AND status = 'INSIDE' AND out_time IS NULL AND attendance_date ${comparator} ?`,
      [employeeId, todayStr]
    );
    await pool.query(
      `UPDATE biometric_lab_attendance
       SET out_time = CONCAT(attendance_date, ' 21:00:00'),
           duration_minutes = 0,
           status = 'OUT_OF_LAB'
       WHERE employee_id = ? AND status = 'IN_LAB' AND out_time IS NULL AND attendance_date ${comparator} ?`,
      [employeeId, todayStr]
    );
  } catch (err) {
    console.error('Error auto-closing previous open sessions:', err);
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const employeeId = searchParams.get('employeeId');

  if (!employeeId) {
    return NextResponse.json({ success: false, message: 'employeeId parameter required' }, { status: 400 });
  }

  const pool = getPool();
  try {
    const now = new Date();
    const { dateStr: todayStr, punchHour } = getIstTimeInfo(now);
    const isPast9Pm = punchHour >= 21;

    // Auto-close any forgotten open sessions (previous days, or today if >= 9:00 PM IST) and mark Absent
    await autoClosePreviousOpenSessions(pool, employeeId, todayStr, isPast9Pm);

    // Fetch active session for today
    const [rows] = await pool.query(
      `SELECT * FROM attendance_records 
       WHERE employeeId = ? AND date = ? 
       ORDER BY punchInTime DESC LIMIT 1`,
      [employeeId, todayStr]
    );

    if (rows.length === 0) {
      return NextResponse.json({
        success: true,
        hasActiveSession: false,
        punchedIn: false,
        onBreak: false,
        activeRecord: null,
        activeBreak: null,
        elapsedWorkSeconds: 0,
        elapsedBreakSeconds: 0
      });
    }

    const activeRecord = rows[0];
    const punchedIn = !activeRecord.punchOutTime;
    const onBreak = activeRecord.breakStatus === 'On Break';

    // Fetch all breaks history for exact second-level calculations
    const [breaksHistory] = await pool.query(
      `SELECT * FROM attendance_breaks WHERE attendanceId = ? ORDER BY startTime ASC`,
      [activeRecord.id]
    );

    let activeBreak = null;
    let completedBreakSeconds = 0;

    for (const b of breaksHistory) {
      if (b.endTime) {
        const start = new Date(b.startTime).getTime();
        const end = new Date(b.endTime).getTime();
        completedBreakSeconds += Math.max(0, Math.floor((end - start) / 1000));
      } else if (!b.endTime && onBreak) {
        activeBreak = b;
      }
    }

    const nowMs = now.getTime();
    const punchInMs = new Date(activeRecord.punchInTime).getTime();

    let liveActiveBreakSeconds = 0;
    if (activeBreak) {
      const breakStartMs = new Date(activeBreak.startTime).getTime();
      liveActiveBreakSeconds = Math.max(0, Math.floor((nowMs - breakStartMs) / 1000));
    }

    const totalBreakSeconds = completedBreakSeconds + liveActiveBreakSeconds;

    let elapsedWorkSeconds = 0;
    if (punchedIn) {
      const totalElapsedSeconds = Math.max(0, Math.floor((nowMs - punchInMs) / 1000));
      elapsedWorkSeconds = Math.max(0, totalElapsedSeconds - totalBreakSeconds);
    } else {
      const punchOutMs = new Date(activeRecord.punchOutTime).getTime();
      const totalElapsedSeconds = Math.max(0, Math.floor((punchOutMs - punchInMs) / 1000));
      elapsedWorkSeconds = Math.max(0, totalElapsedSeconds - completedBreakSeconds);
    }

    return NextResponse.json({
      success: true,
      hasActiveSession: true,
      punchedIn,
      onBreak,
      activeRecord,
      activeBreak,
      breaksHistory,
      completedBreakSeconds,
      elapsedWorkSeconds,
      elapsedBreakSeconds: totalBreakSeconds,
      serverTime: now.toISOString()
    });

  } catch (error) {
    console.error('Attendance Status API Error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Server error' }, { status: 500 });
  }
}
