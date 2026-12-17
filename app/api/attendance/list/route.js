import { NextResponse } from 'next/server';
import { getPool } from '../../db/db.js';
import { getIstTimeInfo, getMinutesBetween } from '../../utils/istDate.js';
import { resolvePunchOutStatus } from '../../utils/attendanceStatusHelper.js';

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const employeeId = searchParams.get('employeeId');
  const date = searchParams.get('date');
  const month = searchParams.get('month'); // YYYY-MM
  const year = searchParams.get('year');   // YYYY
  const startDate = searchParams.get('startDate');
  const endDate = searchParams.get('endDate');
  const status = searchParams.get('status');

  const pool = getPool();

  try {
    let query = `SELECT id, employeeId, employeeName, date, punchInTime, punchOutTime, status, totalWorkMinutes, totalBreakMinutes, netWorkMinutes, remarks, modifiedBy, modifiedReason, breakStatus, punchSource, punchInLatitude, punchInLongitude, punchOutLatitude, punchOutLongitude FROM attendance_records WHERE 1=1`;
    const params = [];

    const search = searchParams.get('search');

    if (employeeId) {
      query += ` AND employeeId = ?`;
      params.push(employeeId);
    }

    if (date) {
      query += ` AND date = ?`;
      params.push(date);
    } else if (month && month !== 'all') {
      query += ` AND date LIKE ?`;
      params.push(`${month}%`);
    } else if (year && year !== 'all') {
      query += ` AND date LIKE ?`;
      params.push(`${year}%`);
    } else if (startDate && endDate) {
      query += ` AND date BETWEEN ? AND ?`;
      params.push(startDate, endDate);
    }



    // Exclude users with DNS Manager role or department
    query += ` AND employeeId COLLATE utf8mb4_unicode_ci NOT IN (
      SELECT id COLLATE utf8mb4_unicode_ci FROM employees 
      WHERE LOWER(role) = 'dns manager' 
         OR LOWER(COALESCE(department, '')) = 'dns manager'
    )`;

    if (search) {
      query += ` AND (LOWER(employeeName) LIKE ? OR LOWER(employeeId) LIKE ? OR LOWER(remarks) LIKE ?)`;
      const term = `%${search.toLowerCase().trim()}%`;
      params.push(term, term, term);
    }

    query += ` ORDER BY date DESC, punchInTime DESC`;

    const [records] = await pool.query(query, params);

    // If querying by specific date, dynamically synthesize absent records for active employees who haven't punched in
    if (date) {
      if (employeeId) {
        if (records.length === 0) {
          const [empRows] = await pool.query(
            `SELECT id, name FROM employees WHERE id = ? AND (status IS NULL OR LOWER(TRIM(status)) NOT IN ('paused', 'inactive')) AND LOWER(role) NOT IN ('admin', 'superadmin', 'management', 'client', 'candidate', 'dns manager') AND LOWER(COALESCE(department, '')) NOT IN ('dns manager')`,
            [employeeId]
          );
          if (empRows.length > 0) {
            records.push({
              id: `virtual_absent_${empRows[0].id}_${date}`,
              employeeId: empRows[0].id,
              employeeName: empRows[0].name,
              date: date,
              punchInTime: null,
              punchOutTime: null,
              status: 'Absent',
              totalWorkMinutes: 0,
              totalBreakMinutes: 0,
              netWorkMinutes: 0,
              ipAddress: null,
              deviceInfo: null,
              remarks: 'Not Punched In / Absent',
              breakStatus: 'None',
              isVirtual: true
            });
          }
        }
      } else {
        const [empRows] = await pool.query(
          `SELECT id, name FROM employees WHERE (status IS NULL OR LOWER(TRIM(status)) NOT IN ('paused', 'inactive')) AND LOWER(role) NOT IN ('admin', 'superadmin', 'management', 'client', 'candidate', 'dns manager') AND LOWER(COALESCE(department, '')) NOT IN ('dns manager')`
        );
        const existingEmpIds = new Set(records.map(r => r.employeeId));

        empRows.forEach(emp => {
          if (!existingEmpIds.has(emp.id)) {
            if (search) {
              const s = search.toLowerCase().trim();
              const nameMatch = (emp.name || '').toLowerCase().includes(s);
              const idMatch = (emp.id || '').toLowerCase().includes(s);
              if (!nameMatch && !idMatch) return;
            }

            records.push({
              id: `virtual_absent_${emp.id}_${date}`,
              employeeId: emp.id,
              employeeName: emp.name,
              date: date,
              punchInTime: null,
              punchOutTime: null,
              status: 'Absent',
              totalWorkMinutes: 0,
              totalBreakMinutes: 0,
              netWorkMinutes: 0,
              ipAddress: null,
              deviceInfo: null,
              remarks: 'Not Punched In / Absent',
              breakStatus: 'None',
              isVirtual: true
            });
          }
        });
      }
    }

    // Summary calculation & dynamic status normalization (ensures old records reflect current hour rules & Late badge)
    const totalRecords = records.length;
    let totalNetMinutes = 0;
    let presentCount = 0;
    let lateCount = 0;
    let halfDayCount = 0;
    let shortHoursCount = 0;
    let incompleteCount = 0;
    let absentCount = 0;
    let autoClosedCount = 0;

    records.forEach(r => {
      const rawSt = (r.status || '').toLowerCase().trim();
      const rem = (r.remarks || '').toLowerCase();
      const isAutoClosed = (rawSt === 'auto closed' || rem.includes('auto punched-out') || rem.includes('auto closed')) && rawSt !== 'absent';
      const isProtectedStatus = Boolean(r.modifiedBy) || rawSt === 'absent' || rawSt.includes('leave') || isAutoClosed;

      // Recompute status from minute-accurate working hours for completed punch-in/out records not manually overridden by Admin
      if (!isProtectedStatus && r.punchInTime && r.punchOutTime) {
        const isEsp32 = (r.punchSource || '').toUpperCase() === 'ESP32_BIOMETRIC';
        let netMins = Number(r.netWorkMinutes || 0);
        if (!isEsp32 && !r.isVirtual) {
          const totalMins = getMinutesBetween(r.punchInTime, r.punchOutTime);
          netMins = Math.max(0, totalMins - Number(r.totalBreakMinutes || 0));
          r.totalWorkMinutes = totalMins;
          r.netWorkMinutes = netMins;
        } else if (netMins <= 0 && !r.isVirtual) {
          const totalMins = getMinutesBetween(r.punchInTime, r.punchOutTime);
          netMins = Math.max(0, totalMins - Number(r.totalBreakMinutes || 0));
          r.netWorkMinutes = netMins;
        }
        r.status = resolvePunchOutStatus(netMins);
      }

      totalNetMinutes += (r.netWorkMinutes || 0);
      const st = (r.status || '').toLowerCase().trim();

      if (isAutoClosed) {
        autoClosedCount++;
      }

      let isLate = st !== 'absent' && !st.includes('leave') && (rawSt.includes('late') || rem.includes('late'));

      if (st !== 'absent' && !st.includes('leave') && !isLate && r.punchInTime) {
        try {
          if (getIstTimeInfo(r.punchInTime).isLate) {
            isLate = true;
          }
        } catch (e) {}
      }

      r.isLate = isLate;

      if (st === 'absent') {
        absentCount++;
      } else if (isLate) {
        lateCount++;
        presentCount++;
      } else if (st === 'present' || st === 'completed' || st === 'overtime' || st === 'active' || isAutoClosed) {
        presentCount++;
      } else if (st.includes('half')) {
        halfDayCount++;
      } else if (st === 'short hours') {
        shortHoursCount++;
      } else if (st === 'incomplete') {
        incompleteCount++;
      }
    });

    const totalWorkHours = (totalNetMinutes / 60).toFixed(1);
    const avgWorkHours = totalRecords > 0 ? (totalNetMinutes / 60 / totalRecords).toFixed(1) : '0.0';

    // Sanitize records to prevent data exposure
    const safeRecords = records.map(r => {
      const { ipAddress, deviceInfo, modifiedReason, ...safeData } = r;
      return safeData;
    });

    return NextResponse.json({
      success: true,
      records: safeRecords,
      summary: {
        totalRecords,
        presentCount,
        lateCount,
        halfDayCount,
        shortHoursCount,
        incompleteCount,
        absentCount,
        autoClosedCount,
        totalWorkHours,
        totalNetMinutes,
        avgWorkHours
      }
    });

  } catch (error) {
    console.error('Attendance List API Error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Server error' }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ success: false, error: 'Attendance record ID is required.' }, { status: 400 });
    }

    const pool = getPool();

    // 1. Delete associated logs if any
    try {
      await pool.execute(`DELETE FROM attendance_logs WHERE record_id = ? OR attendance_id = ?`, [id, id]);
    } catch (e) {}

    // 2. Delete attendance record
    const [result] = await pool.execute(`DELETE FROM attendance_records WHERE id = ?`, [id]);

    if (result.affectedRows === 0) {
      return NextResponse.json({ success: false, error: 'Record not found or already deleted.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      message: 'Attendance record deleted successfully.',
    });
  } catch (err) {
    console.error('Delete Attendance Record Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

