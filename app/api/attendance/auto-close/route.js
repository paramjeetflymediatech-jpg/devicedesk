import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { getIstTimeInfo, formatLocalDate, getMinutesBetween } from '../../utils/istDate.js';
import { notifyMissedPunchOutAbsent } from '../../utils/attendanceStatusHelper.js';

export async function POST(req) {
  try {
    const body = await req.json();
    const expectedSecret = process.env.SOCKET_INTERNAL_SECRET || 'devicedesk_socket_secret_2026';

    if (body.secret !== expectedSecret) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const pool = getPool();
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const { zonedDateTime, dateStr, timeIso } = getIstTimeInfo();
      const nowIso = timeIso;
      const todayStr = dateStr;

      // Find all open sessions across ALL employees
      const [openRows] = await connection.execute(
        `SELECT * FROM attendance_records 
         WHERE punchOutTime IS NULL AND date <= ? 
         FOR UPDATE`,
        [todayStr]
      );

      let closedCount = 0;
      const missedAbsentAlerts = [];

      for (const record of openRows) {
        // If it's a previous day, auto close at 09:00 PM IST of that day. 
        // If it's today, auto close at the current time (which should be 9:00 PM IST when triggered).
        const isToday = record.date === todayStr;
        const autoPunchOutIso = isToday ? nowIso : `${record.date}T21:00:00+05:30`;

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
          closedCount++;
          continue;
        }

        // 1. Close any open breaks
        await connection.execute(
          `UPDATE attendance_breaks SET endTime = ? WHERE attendanceId = ? AND endTime IS NULL`,
          [autoPunchOutIso, record.id]
        );

        // 2. Re-calculate break time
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

        const remarksSuffix = ' | Missed Punch-Out by 09:00 PM (Marked Absent)';

        const [updateRes] = await connection.execute(
          `UPDATE attendance_records SET 
            punchOutTime = ?, 
            totalWorkMinutes = ?, 
            totalBreakMinutes = ?, 
            netWorkMinutes = ?, 
            status = ?, 
            breakStatus = 'Completed',
            remarks = COALESCE(CONCAT(remarks, ?), ?)
           WHERE id = ? AND punchOutTime IS NULL`,
          [autoPunchOutIso, totalWorkMins, totalBreakMins, netWorkMins, finalStatus, remarksSuffix, remarksSuffix.substring(3), record.id]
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

        closedCount++;
      }

      // Close any open biometric room/lab sessions so nobody remains INSIDE overnight
      await connection.execute(
        `UPDATE biometric_door_sessions
         SET out_time = CONCAT(attendance_date, ' 21:00:00'),
             duration_minutes = 0,
             status = 'AUTO_CLOSED'
         WHERE status = 'INSIDE' AND out_time IS NULL AND attendance_date <= ?`,
        [todayStr]
      );
      await connection.execute(
        `UPDATE biometric_lab_attendance
         SET out_time = CONCAT(attendance_date, ' 21:00:00'),
             duration_minutes = 0,
             status = 'OUT_OF_LAB'
         WHERE status = 'IN_LAB' AND out_time IS NULL AND attendance_date <= ?`,
        [todayStr]
      );

      await connection.commit();
      console.log(`[API /attendance/auto-close] Successfully auto-closed ${closedCount} orphaned sessions.`);

      for (const alertData of missedAbsentAlerts) {
        notifyMissedPunchOutAbsent({ pool, ...alertData }).catch((mailErr) =>
          console.warn('[API /attendance/auto-close] Missed punch-out Absent email error:', mailErr)
        );
      }

      // Additionally, generate 'Absent' records for employees who never punched in today
      try {
        await connection.beginTransaction();
        // Skip Sundays (ISO dayOfWeek === 7)
        if (zonedDateTime.dayOfWeek !== 7) {
          const [employees] = await connection.execute(
            `SELECT id, name FROM employees WHERE (status IS NULL OR status != 'Paused') AND LOWER(role) NOT IN ('admin', 'superadmin', 'management', 'client', 'candidate', 'dns manager') AND LOWER(COALESCE(department, '')) NOT IN ('dns manager')`
          );
          
          const [todayRecords] = await connection.execute(
            `SELECT employeeId FROM attendance_records WHERE date = ?`,
            [todayStr]
          );
          const presentIds = new Set(todayRecords.map(r => r.employeeId));
          
          let absentCount = 0;
          for (const emp of employees) {
            if (!presentIds.has(emp.id)) {
              const recordId = `absent_${emp.id}_${todayStr}`;
              const absentPunchOut = `${todayStr}T21:00:00+05:30`;
              await connection.execute(
                `INSERT IGNORE INTO attendance_records 
                 (id, employeeId, employeeName, date, punchInTime, punchOutTime, status, totalWorkMinutes, totalBreakMinutes, netWorkMinutes, remarks)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  recordId, emp.id, emp.name, todayStr, '', absentPunchOut, 'Absent', 0, 0, 0, 'Auto-generated Absent (End of Day)'
                ]
              );
              absentCount++;
            }
          }
          console.log(`[API /attendance/auto-close] Generated ${absentCount} absent records for today.`);
        }
        await connection.commit();
      } catch (absentErr) {
        await connection.rollback();
        console.error('[API /attendance/auto-close] Error generating absent records:', absentErr);
      }

      return NextResponse.json({ success: true, closedCount, message: 'Auto-close complete' });
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }

  } catch (error) {
    console.error('[API /attendance/auto-close] Error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
