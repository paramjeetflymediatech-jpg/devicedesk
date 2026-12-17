import { sendMailNotification } from './mailHelper.js';
import { formatIstTime, formatDurationMinutes } from './istDate.js';

export const HALF_DAY_MINUTES = 240; // Exactly 4 hours = Half Day (< 4h = Short Hours)
export const FULL_DAY_MIN_MINUTES = 540; // Exactly 9 hours net working time required for Completed
export const OVERTIME_MIN_MINUTES = 540; // > 9 hours = Overtime

/**
 * Resolves the arrival status on punch-in based on IST time:
 * - <= 09:40 AM: 'Present'
 * - 09:41 AM - 01:30 PM: 'Late'
 * - > 01:30 PM: 'Half Day'
 */
export function resolvePunchInStatus({ isLate, isHalfDayArrival }) {
  if (isHalfDayArrival) return 'Half Day';
  if (isLate) return 'Late';
  return 'Present';
}

/**
 * Resolves the final attendance status upon punch-out based on exact net working minutes:
 * - If employee punched in after 01:30 PM IST (isHalfDayArrival) OR punched out before 02:00 PM IST (isEarlyHalfDayPunchOut):
 *   - < 240 mins (< 4h): 'Short Hours'
 *   - >= 240 mins (4h - 8h 59m): 'Half Day'
 *   - === 540 mins (= 9h 00m): 'Completed'
 *   - > 540 mins (> 9h 00m): 'Overtime'
 * - Standard shift (arrival <= 01:30 PM & punch-out >= 02:00 PM):
 *   - < 240 mins (< 4h): 'Short Hours'
 *   - === 240 mins (= 4h 00m): 'Half Day'
 *   - 241..539 mins (4h 01m - 8h 59m): 'Incomplete'
 *   - === 540 mins (= 9h 00m): 'Completed'
 *   - > 540 mins (> 9h 00m): 'Overtime'
 */
export function resolvePunchOutStatus(netWorkMinutes, options = {}) {
  const mins = Math.max(0, Number(netWorkMinutes) || 0);
  const isHalfDayArrival = Boolean(options?.isHalfDayArrival);
  const isEarlyHalfDayPunchOut = Boolean(options?.isEarlyHalfDayPunchOut);

  if (mins < HALF_DAY_MINUTES) {
    return 'Short Hours';
  }
  if (mins === HALF_DAY_MINUTES) {
    return 'Half Day';
  }
  if (mins < FULL_DAY_MIN_MINUTES) {
    return (isHalfDayArrival || isEarlyHalfDayPunchOut) ? 'Half Day' : 'Incomplete';
  }
  if (mins === FULL_DAY_MIN_MINUTES) {
    return 'Completed';
  }
  return 'Overtime';
}

/**
 * Fetches employee profile info for email alerts.
 */
async function getEmployeeProfile(pool, employeeId, fallbackName) {
  let empEmail = null;
  let empName = fallbackName || 'Employee';
  let empDept = 'General';
  let empRole = 'Team Member';

  try {
    const [empRows] = await pool.execute(
      `SELECT id, name, email, department, role FROM employees WHERE id = ? LIMIT 1`,
      [employeeId]
    );
    if (empRows.length > 0) {
      empEmail = empRows[0].email ? empRows[0].email.trim() : null;
      empName = empRows[0].name || empName;
      empDept = empRows[0].department || empDept;
      empRole = empRows[0].role || empRole;
    }
  } catch (empErr) {
    console.warn('[attendanceStatusHelper] Failed to fetch employee details:', empErr.message);
  }

  return { empEmail, empName, empDept, empRole };
}

/**
 * Collects unique active HR recipient emails from DB + environment fallback.
 */
async function getHrRecipientEmails(pool) {
  const emails = new Set();

  try {
    const [rows] = await pool.execute(
      `SELECT DISTINCT email FROM employees
       WHERE (LOWER(COALESCE(role, '')) IN ('hr', 'admin', 'superadmin', 'management')
          OR LOWER(COALESCE(role, '')) LIKE '%hr%'
          OR LOWER(COALESCE(department, '')) IN ('hr', 'human resources')
          OR LOWER(COALESCE(department, '')) LIKE '%hr%')
         AND email IS NOT NULL AND TRIM(email) != ''
         AND (status IS NULL OR LOWER(TRIM(status)) NOT IN ('paused', 'inactive'))`
    );
    for (const r of rows) {
      if (r.email) emails.add(r.email.trim());
    }
  } catch (err) {
    console.warn('[attendanceStatusHelper] Failed to query HR emails:', err.message);
  }

  const envHr = process.env.HR_EMAILS || process.env.SUPPORT_EMAILS || '';
  envHr.split(',').forEach((e) => {
    const trimmed = e.trim();
    if (trimmed) emails.add(trimmed);
  });

  return Array.from(emails);
}

/**
 * Shared dispatcher sending distinct user & HR email notifications without leaking HR recipient list to employee.
 */
async function dispatchUserAndHrEmails({
  pool,
  empEmail,
  buildUserEmail,
  buildHrEmail
}) {
  const hrEmails = await getHrRecipientEmails(pool);
  const dispatches = [];

  if (empEmail) {
    const { subject, text, html } = buildUserEmail();
    dispatches.push(sendMailNotification({ to: empEmail, subject, text, html }));
  }

  const hrTargets = hrEmails.filter((e) => !empEmail || e.toLowerCase() !== empEmail.toLowerCase());
  if (hrTargets.length > 0) {
    const { subject, text, html } = buildHrEmail();
    dispatches.push(sendMailNotification({ to: hrTargets, subject, text, html }));
  }

  if (dispatches.length > 0) {
    await Promise.allSettled(dispatches);
  }

  return {
    success: true,
    userNotified: Boolean(empEmail),
    hrNotifiedCount: hrTargets.length
  };
}

/**
 * Sends incomplete working hours email alerts to both the employee and HR
 * whenever net working minutes are below the required full-day threshold (540 mins / 9h).
 */
export async function notifyIncompleteWorkingHours({
  pool,
  employeeId,
  employeeName,
  dateStr,
  punchInTime,
  punchOutTime,
  netWorkMinutes,
  totalBreakMinutes = 0,
  status,
  source = 'Web/Mobile'
}) {
  const netMins = Math.max(0, Number(netWorkMinutes) || 0);
  if (netMins >= FULL_DAY_MIN_MINUTES) {
    return { skipped: true, reason: 'Required working hours completed' };
  }

  try {
    const { empEmail, empName, empDept, empRole } = await getEmployeeProfile(pool, employeeId, employeeName);
    const shortfallMins = Math.max(0, FULL_DAY_MIN_MINUTES - netMins);

    const workedLabel = formatDurationMinutes(netMins);
    const requiredLabel = formatDurationMinutes(FULL_DAY_MIN_MINUTES);
    const shortfallLabel = formatDurationMinutes(shortfallMins);
    const breakLabel = `${Math.max(0, Number(totalBreakMinutes) || 0)} mins`;
    const inLabel = punchInTime ? formatIstTime(punchInTime) : '-';
    const outLabel = punchOutTime ? formatIstTime(punchOutTime) : '-';
    const finalStatus = status || resolvePunchOutStatus(netMins);

    return await dispatchUserAndHrEmails({
      pool,
      empEmail,
      buildUserEmail: () => ({
        subject: `⚠️ Incomplete Working Hours Notice (${dateStr}) - ${finalStatus}`,
        text: [
          `Hello ${empName},`,
          '',
          `Your attendance for ${dateStr} has been marked as "${finalStatus}" because your completed net working hours (${workedLabel}) are below the required full-day shift (${requiredLabel}).`,
          '',
          `Summary:`,
          `- Date: ${dateStr}`,
          `- Punch In: ${inLabel}`,
          `- Punch Out: ${outLabel}`,
          `- Break Duration: ${breakLabel}`,
          `- Net Working Hours: ${workedLabel}`,
          `- Required Hours: ${requiredLabel}`,
          `- Shortfall: ${shortfallLabel}`,
          `- Status: ${finalStatus}`,
          `- Source: ${source}`,
          '',
          `If you had an approved half-day, early leave, or need attendance regularization, please contact HR or submit a regularization request.`,
          '',
          `Regards,`,
          `DeviceDesk Attendance & HR Team`
        ].join('\n'),
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
            <div style="background-color: #d97706; padding: 16px 20px; border-radius: 8px 8px 0 0; color: #ffffff;">
              <h2 style="margin: 0; font-size: 19px;">⚠️ Incomplete Working Hours Notice</h2>
              <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.95;">Date: <strong>${dateStr}</strong> • Status: <strong>${finalStatus}</strong></p>
            </div>
            <div style="padding: 20px; color: #1e293b; line-height: 1.6;">
              <p style="margin-top: 0;">Hello <strong>${empName}</strong>,</p>
              <p>Your attendance for <strong>${dateStr}</strong> has been marked as <strong style="color: #b45309;">${finalStatus}</strong> because you logged <strong>${workedLabel}</strong> out of the required <strong>${requiredLabel}</strong> net working hours.</p>
              <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; border: 1px solid #e2e8f0;">
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569; width: 42%;">Punch In</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${inLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Punch Out</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${outLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Break Time</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${breakLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Net Working Hours</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #d97706;">${workedLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Required Working Hours</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${requiredLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Shortfall</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #dc2626;">${shortfallLabel}</td></tr>
                <tr><td style="padding: 8px 12px; font-weight: bold; color: #475569;">Recorded Status</td><td style="padding: 8px 12px;"><span style="background: #fef3c7; color: #92400e; padding: 3px 10px; border-radius: 12px; font-weight: bold; font-size: 12px;">${finalStatus}</span></td></tr>
              </table>
              <p style="font-size: 13px; color: #475569; margin-bottom: 0;">If you had approved leave or need an attendance adjustment, please contact HR.</p>
            </div>
            <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; text-align: center; font-size: 12px; color: #64748b;">
              DeviceDesk Attendance Monitor • Fly Media Technology
            </div>
          </div>
        `
      }),
      buildHrEmail: () => ({
        subject: `⚠️ HR Alert: Incomplete Working Hours - ${empName} (${finalStatus}) [${dateStr}]`,
        text: [
          `HR Attendance Alert: Incomplete Working Hours`,
          '',
          `Employee: ${empName} (${employeeId})`,
          `Role / Department: ${empRole} / ${empDept}`,
          `Date: ${dateStr}`,
          `Punch In: ${inLabel}`,
          `Punch Out: ${outLabel}`,
          `Break Duration: ${breakLabel}`,
          `Net Working Hours: ${workedLabel} (Required: ${requiredLabel})`,
          `Shortfall: ${shortfallLabel}`,
          `Status: ${finalStatus}`,
          `Source: ${source}`,
          '',
          `Please review in the DeviceDesk Admin Attendance Portal.`
        ].join('\n'),
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
            <div style="background-color: #b45309; padding: 16px 20px; border-radius: 8px 8px 0 0; color: #ffffff;">
              <h2 style="margin: 0; font-size: 19px;">⚠️ HR Alert: Incomplete Working Hours</h2>
              <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.95;"><strong>${empName}</strong> (${empDept}) punched out early on ${dateStr}</p>
            </div>
            <div style="padding: 20px; color: #1e293b; line-height: 1.6;">
              <table style="width: 100%; border-collapse: collapse; margin: 10px 0 16px 0; font-size: 13px; border: 1px solid #e2e8f0;">
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569; width: 42%;">Employee</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;"><strong>${empName}</strong> (${employeeId})</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Department / Role</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${empDept} / ${empRole}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Date</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${dateStr}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Punch In / Out</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${inLabel} → ${outLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Break Time</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${breakLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Net Working Hours</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #d97706;">${workedLabel} (Required: ${requiredLabel})</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Shortfall</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #dc2626;">${shortfallLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Status</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;"><span style="background: #fef3c7; color: #92400e; padding: 3px 10px; border-radius: 12px; font-weight: bold; font-size: 12px;">${finalStatus}</span></td></tr>
                <tr><td style="padding: 8px 12px; font-weight: bold; color: #475569;">Source</td><td style="padding: 8px 12px;">${source}</td></tr>
              </table>
            </div>
            <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; text-align: center; font-size: 12px; color: #64748b;">
              DeviceDesk HR & Attendance Monitor • Fly Media Technology
            </div>
          </div>
        `
      })
    });
  } catch (err) {
    console.warn('[attendanceStatusHelper] notifyIncompleteWorkingHours error:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Sends email alerts to both the employee and HR when an employee fails to punch out by 9:00 PM IST
 * and their shift is automatically marked Absent.
 */
export async function notifyMissedPunchOutAbsent({
  pool,
  employeeId,
  employeeName,
  dateStr,
  punchInTime,
  punchOutTime,
  netWorkMinutes = 0,
  totalBreakMinutes = 0
}) {
  try {
    const { empEmail, empName, empDept, empRole } = await getEmployeeProfile(pool, employeeId, employeeName);

    const inLabel = punchInTime ? formatIstTime(punchInTime) : '-';
    const outLabel = punchOutTime ? formatIstTime(punchOutTime) : '09:00 PM';
    const workedLabel = formatDurationMinutes(Math.max(0, Number(netWorkMinutes) || 0));
    const breakLabel = `${Math.max(0, Number(totalBreakMinutes) || 0)} mins`;

    return await dispatchUserAndHrEmails({
      pool,
      empEmail,
      buildUserEmail: () => ({
        subject: `❌ Marked Absent (${dateStr}) - Missed Punch-Out by 9:00 PM`,
        text: [
          `Hello ${empName},`,
          '',
          `You punched in on ${dateStr} at ${inLabel}, but did not punch out before the 09:00 PM IST cutoff.`,
          `As per company attendance policy, your attendance for ${dateStr} has been closed at ${outLabel} and marked as "Absent".`,
          '',
          `Summary:`,
          `- Date: ${dateStr}`,
          `- Punch In: ${inLabel}`,
          `- Auto-Closed Cutoff: ${outLabel} (9:00 PM IST)`,
          `- Break Duration: ${breakLabel}`,
          `- Logged Duration: ${workedLabel}`,
          `- Recorded Status: Absent`,
          '',
          `If you worked your shift and forgot to punch out, please contact HR for attendance regularization.`,
          '',
          `Regards,`,
          `DeviceDesk Attendance & HR Team`
        ].join('\n'),
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #fecaca; border-radius: 12px; background-color: #ffffff;">
            <div style="background-color: #dc2626; padding: 16px 20px; border-radius: 8px 8px 0 0; color: #ffffff;">
              <h2 style="margin: 0; font-size: 19px;">❌ Attendance Marked Absent</h2>
              <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.95;">Date: <strong>${dateStr}</strong> • Missed Punch-Out by 9:00 PM</p>
            </div>
            <div style="padding: 20px; color: #1e293b; line-height: 1.6;">
              <p style="margin-top: 0;">Hello <strong>${empName}</strong>,</p>
              <p>You punched in on <strong>${dateStr}</strong> at <strong>${inLabel}</strong>, but did not punch out before the <strong>09:00 PM IST</strong> cutoff. Your attendance for this date has been marked as <strong style="color: #dc2626;">Absent</strong>.</p>
              <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; border: 1px solid #e2e8f0;">
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569; width: 42%;">Date</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${dateStr}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Morning Punch In</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${inLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Cutoff Auto-Close</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${outLabel} (9:00 PM IST)</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Break Time</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${breakLabel}</td></tr>
                <tr><td style="padding: 8px 12px; font-weight: bold; color: #475569;">Recorded Status</td><td style="padding: 8px 12px;"><span style="background: #fee2e2; color: #991b1b; padding: 3px 10px; border-radius: 12px; font-weight: bold; font-size: 12px;">Absent</span></td></tr>
              </table>
              <p style="font-size: 13px; color: #475569; margin-bottom: 0;">If you forgot to punch out at the end of your shift, please contact HR for attendance regularization.</p>
            </div>
            <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; text-align: center; font-size: 12px; color: #64748b;">
              DeviceDesk Attendance Monitor • Fly Media Technology
            </div>
          </div>
        `
      }),
      buildHrEmail: () => ({
        subject: `❌ HR Alert: ${empName} Marked Absent (${dateStr}) - Missed 9:00 PM Punch-Out`,
        text: [
          `HR Attendance Alert: Employee Marked Absent (Missed 9:00 PM Punch-Out)`,
          '',
          `Employee: ${empName} (${employeeId})`,
          `Role / Department: ${empRole} / ${empDept}`,
          `Date: ${dateStr}`,
          `Morning Punch In: ${inLabel}`,
          `Cutoff Time: ${outLabel} (9:00 PM IST)`,
          `Break Duration: ${breakLabel}`,
          `Logged Duration: ${workedLabel}`,
          `Recorded Status: Absent`,
          `Reason: Missed Punch-Out by 09:00 PM`,
          '',
          `Please review in the DeviceDesk Admin Attendance Portal.`
        ].join('\n'),
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #fecaca; border-radius: 12px; background-color: #ffffff;">
            <div style="background-color: #991b1b; padding: 16px 20px; border-radius: 8px 8px 0 0; color: #ffffff;">
              <h2 style="margin: 0; font-size: 19px;">❌ HR Alert: Marked Absent (Missed Punch-Out)</h2>
              <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.95;"><strong>${empName}</strong> (${empDept}) did not punch out by 9:00 PM on ${dateStr}</p>
            </div>
            <div style="padding: 20px; color: #1e293b; line-height: 1.6;">
              <table style="width: 100%; border-collapse: collapse; margin: 10px 0 16px 0; font-size: 13px; border: 1px solid #e2e8f0;">
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569; width: 42%;">Employee</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;"><strong>${empName}</strong> (${employeeId})</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Department / Role</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${empDept} / ${empRole}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Date</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${dateStr}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Morning Punch In</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${inLabel}</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Cutoff Auto-Close</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">${outLabel} (9:00 PM IST)</td></tr>
                <tr><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #475569;">Reason</td><td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #b91c1c; font-weight: 600;">Did not punch out before 9:00 PM IST</td></tr>
                <tr><td style="padding: 8px 12px; font-weight: bold; color: #475569;">Recorded Status</td><td style="padding: 8px 12px;"><span style="background: #fee2e2; color: #991b1b; padding: 3px 10px; border-radius: 12px; font-weight: bold; font-size: 12px;">Absent</span></td></tr>
              </table>
            </div>
            <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; text-align: center; font-size: 12px; color: #64748b;">
              DeviceDesk HR & Attendance Monitor • Fly Media Technology
            </div>
          </div>
        `
      })
    });
  } catch (err) {
    console.warn('[attendanceStatusHelper] notifyMissedPunchOutAbsent error:', err.message);
    return { success: false, error: err.message };
  }
}
