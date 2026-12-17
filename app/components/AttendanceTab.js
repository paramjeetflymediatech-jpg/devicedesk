"use client";
import React, { useState, useEffect } from "react";
import Swal from "sweetalert2";
import AttendanceWidget from "./AttendanceWidget";
import { FiDownload, FiPlus, FiX } from "react-icons/fi";
import { formatIstTime, getIstTimeInfo, getMinutesBetween } from "../utils/istDate";

export default function AttendanceTab({ user, mode }) {
  const userDbRole = (user?.dbRole || '').toLowerCase();
  const userEmail = (user?.email || '').toLowerCase();
  // Full Admin privileges (viewing all company logs) reserved strictly for Root Admin, Executive Management, HR, and Superadmin
  const isFullAdmin = 
    ['admin', 'management', 'superadmin', 'executive', 'hr management'].includes(userDbRole) ||
    userDbRole.includes('hr') ||
    ['admin@yopmail.com', 'pravi@yopmail.com'].includes(userEmail);
  const isAdmin = mode === 'personal' ? false : isFullAdmin;

  const [records, setRecords] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Filters
  const [filterType, setFilterType] = useState("monthly"); // all | monthly | daily | weekly | yearly | custom
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const { dateStr } = getIstTimeInfo();
    return dateStr.substring(0, 7);
  });
  const [selectedDate, setSelectedDate] = useState(() => {
    const { dateStr } = getIstTimeInfo();
    return dateStr;
  });
  const [selectedWeekDate, setSelectedWeekDate] = useState(() => {
    const { dateStr } = getIstTimeInfo();
    return dateStr;
  });
  const [selectedYear, setSelectedYear] = useState(() => {
    return String(new Date().getFullYear());
  });
  const [fromDate, setFromDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  });
  const [toDate, setToDate] = useState(() => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  });

  const [statusFilter, setStatusFilter] = useState("ALL");
  const [searchEmployee, setSearchEmployee] = useState("");

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Regularize Modal State
  const [showRegModal, setShowRegModal] = useState(false);
  const [regData, setRegData] = useState({
    recordId: "",
    employeeId: "",
    employeeName: "",
    date: "",
    punchInTime: "",
    punchOutTime: "",
    status: "Present",
    reason: "",
    remarks: "",
  });
  const [regSubmitting, setRegSubmitting] = useState(false);

  const getWeekRange = (dateStr) => {
    if (!dateStr) return { startDate: "", endDate: "" };
    const curr = new Date(dateStr);
    const day = curr.getDay();
    const firstday = new Date(curr.getTime() - day * 24 * 60 * 60 * 1000);
    const lastday = new Date(firstday.getTime() + 6 * 24 * 60 * 60 * 1000);

    const pad = (n) => String(n).padStart(2, '0');
    const formatDate = (d) => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;

    return {
      startDate: formatDate(firstday),
      endDate: formatDate(lastday)
    };
  };

  const fetchLogs = async () => {
    setLoading(true);
    try {
      let url = `/api/attendance/list?status=${encodeURIComponent(statusFilter)}`;
      
      if (filterType === "daily") {
        url += `&date=${encodeURIComponent(selectedDate)}`;
      } else if (filterType === "weekly") {
        const { startDate, endDate } = getWeekRange(selectedWeekDate);
        url += `&startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`;
      } else if (filterType === "monthly" && selectedMonth) {
        url += `&month=${encodeURIComponent(selectedMonth)}`;
      } else if (filterType === "yearly" && selectedYear) {
        url += `&year=${encodeURIComponent(selectedYear)}`;
      } else if (filterType === "custom" && fromDate && toDate) {
        url += `&startDate=${encodeURIComponent(fromDate)}&endDate=${encodeURIComponent(toDate)}`;
      }

      if (searchEmployee.trim()) {
        url += `&search=${encodeURIComponent(searchEmployee.trim())}`;
      }

      if (!isAdmin && user?.id) {
        url += `&employeeId=${encodeURIComponent(user.id)}`;
      }

      const res = await fetch(url);
      const data = await res.json();

      if (data.success) {
        setRecords(data.records || []);
        setSummary(data.summary || null);
      }
    } catch (err) {
      console.error("Failed to load attendance logs", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    requestAnimationFrame(() => fetchLogs());
  }, [selectedMonth, selectedDate, selectedWeekDate, selectedYear, fromDate, toDate, filterType, searchEmployee, user?.id, isAdmin]);

  const handleRegularizeSubmit = async (e) => {
    e.preventDefault();
    if (!regData.employeeId || !regData.date || !regData.punchInTime || !regData.reason) {
      Swal.fire({
        icon: "warning",
        title: "Incomplete Form",
        text: "Please fill in all required fields including reason.",
        background: "#161b22",
        color: "#f0f6fc"
      });
      return;
    }

    setRegSubmitting(true);
    try {
      const res = await fetch("/api/attendance/regularize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...regData,
          adminName: user.name || "Admin",
        }),
      });

      const data = await res.json();
      if (data.success) {
        Swal.fire({
          icon: "success",
          title: "Success",
          text: data.message,
          background: "#161b22",
          color: "#f0f6fc"
        });
        setShowRegModal(false);
        fetchLogs();
      } else {
        Swal.fire({
          icon: "error",
          title: "Error",
          text: data.message,
          background: "#161b22",
          color: "#f0f6fc"
        });
      }
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Error",
        text: "Could not submit regularization request",
        background: "#161b22",
        color: "#f0f6fc"
      });
    } finally {
      setRegSubmitting(false);
    }
  };

  const exportToCSV = () => {
    if (!records.length) {
      Swal.fire({
        icon: "info",
        title: "No Data",
        text: "No attendance records to export.",
        background: "#161b22",
        color: "#f0f6fc"
      });
      return;
    }

    const headers = ["Employee ID", "Employee Name", "Date", "Punch In", "Morning Status", "Punch Out", "Work Status", "Work Mins", "Break Mins", "Net Work Mins", "IP Address", "Modified By"];
    const rows = records.map(r => [
      r.employeeId,
      `"${r.employeeName || ''}"`,
      r.date,
      r.punchInTime ? formatIstTime(r.punchInTime) : '',
      r.morningStatus || (r.isLate ? 'Late' : (r.status === 'Absent' ? 'Absent' : 'On Time')),
      r.punchOutTime ? formatIstTime(r.punchOutTime) : '',
      r.status,
      r.totalWorkMinutes,
      r.totalBreakMinutes,
      r.netWorkMinutes,
      r.ipAddress || '',
      r.modifiedBy || ''
    ]);

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Attendance_Report_${selectedMonth}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Base records matching period & search (independent of statusFilter)
  const baseRecords = records.filter(r => {
    // 1. Month Filter check (client fallback)
    if (filterType === "monthly" && selectedMonth) {
      if (r.date && !r.date.startsWith(selectedMonth)) {
        return false;
      }
    }

    // 2. Daily Filter check (client fallback)
    if (filterType === "daily" && selectedDate) {
      if (r.date !== selectedDate) {
        return false;
      }
    }

    // 3. Weekly Filter check (client fallback)
    if (filterType === "weekly" && selectedWeekDate) {
      const { startDate, endDate } = getWeekRange(selectedWeekDate);
      if (r.date < startDate || r.date > endDate) {
        return false;
      }
    }

    // 4. Yearly Filter check (client fallback)
    if (filterType === "yearly" && selectedYear) {
      if (r.date && !r.date.startsWith(selectedYear)) {
        return false;
      }
    }

    // 5. Custom Filter check (client fallback)
    if (filterType === "custom" && fromDate && toDate) {
      if (r.date < fromDate || r.date > toDate) {
        return false;
      }
    }

    // 6. Employee & Search Filter check
    if (searchEmployee.trim()) {
      const term = searchEmployee.trim().toLowerCase();
      const nameMatch = r.employeeName && r.employeeName.toLowerCase().includes(term);
      const idMatch = r.employeeId && r.employeeId.toLowerCase().includes(term);
      const dateMatch = r.date && r.date.toLowerCase().includes(term);
      const remarksMatch = r.remarks && r.remarks.toLowerCase().includes(term);
      const statusMatch = r.status && r.status.toLowerCase().includes(term);
      const ipMatch = r.ipAddress && r.ipAddress.toLowerCase().includes(term);

      if (!nameMatch && !idMatch && !dateMatch && !remarksMatch && !statusMatch && !ipMatch) {
        return false;
      }
    }

    return true;
  });

  // Calculate summary stats from baseRecords so all card counts stay accurate regardless of current active status filter
  const summaryStats = React.useMemo(() => {
    let totalNetMinutes = 0;
    let presentCount = 0;
    let lateCount = 0;
    let halfDayCount = 0;
    let absentCount = 0;
    let autoClosedCount = 0;

    baseRecords.forEach(r => {
      totalNetMinutes += (r.netWorkMinutes || 0);
      const st = (r.status || '').toLowerCase().trim();
      const rem = (r.remarks || '').toLowerCase();

      const isAutoClosed = (st === 'auto closed' || rem.includes('auto punched-out') || rem.includes('auto closed')) && st !== 'absent';
      if (isAutoClosed) {
        autoClosedCount++;
      }

      let isHalfDayArrival = Boolean(r.isHalfDayArrival);
      let isLate = false;
      if (st !== 'absent' && !st.includes('leave')) {
        if (r.punchInTime) {
          try {
            const pInfo = getIstTimeInfo(r.punchInTime);
            isHalfDayArrival = Boolean(pInfo.isHalfDayArrival);
            isLate = Boolean(pInfo.isLate) && !isHalfDayArrival;
          } catch (e) {
            isLate = !isHalfDayArrival && (Boolean(r.isLate) || st.includes('late') || rem.includes('late'));
          }
        } else {
          isLate = !isHalfDayArrival && (Boolean(r.isLate) || st.includes('late') || rem.includes('late'));
        }
      }

      if (st === 'absent') {
        absentCount++;
      } else if (isLate) {
        lateCount++;
        presentCount++;
      } else if (st === 'present' || st === 'working' || st === 'on break' || st === 'completed' || st === 'overtime' || st === 'active' || isAutoClosed) {
        presentCount++;
      } else if (st.includes('half')) {
        halfDayCount++;
      }
    });

    if (summary && baseRecords.length === records.length) {
      presentCount = Math.max(presentCount, summary.presentCount || 0);
      lateCount = Math.max(lateCount, summary.lateCount || 0);
      if (summary.absentCount !== undefined) {
        absentCount = summary.absentCount;
      }
      if (summary.autoClosedCount !== undefined) {
        autoClosedCount = Math.max(autoClosedCount, summary.autoClosedCount);
      }
      if (summary.totalNetMinutes && summary.totalNetMinutes > totalNetMinutes) {
        totalNetMinutes = summary.totalNetMinutes;
      }
    }

    return {
      totalRecords: baseRecords.length,
      presentCount,
      lateCount,
      halfDayCount,
      absentCount,
      autoClosedCount,
      totalNetMinutes
    };
  }, [baseRecords, summary, records.length]);

  // Filter baseRecords by statusFilter for table display
  const filteredRecords = baseRecords.filter(r => {
    if (statusFilter && statusFilter !== "ALL") {
      const st = (r.status || "").toLowerCase().trim();
      const rem = (r.remarks || "").toLowerCase();
      const isAutoClosed = (st === 'auto closed' || rem.includes('auto punched-out') || rem.includes('auto closed')) && st !== 'absent';
      let isHalfDayArrival = Boolean(r.isHalfDayArrival);
      let isLate = false;
      if (st !== 'absent' && !st.includes('leave')) {
        if (r.punchInTime) {
          try {
            const pInfo = getIstTimeInfo(r.punchInTime);
            isHalfDayArrival = Boolean(pInfo.isHalfDayArrival);
            isLate = Boolean(pInfo.isLate) && !isHalfDayArrival;
          } catch (e) {
            isLate = !isHalfDayArrival && (Boolean(r.isLate) || st.includes('late') || rem.includes('late'));
          }
        } else {
          isLate = !isHalfDayArrival && (Boolean(r.isLate) || st.includes('late') || rem.includes('late'));
        }
      }

      const isPresent = st !== 'absent' && (isLate || st === 'present' || st === 'working' || st === 'on break' || st === 'completed' || st === 'overtime' || st === 'active' || isAutoClosed);
      const isHalfDay = st.includes('half');
      const isShortHours = st === 'short hours';
      const isIncomplete = st === 'incomplete';
      
      const sf = statusFilter.toLowerCase();
      if (sf === "present" && !isPresent) return false;
      if (sf === "late" && !isLate) return false;
      if (sf === "short hours" && !isShortHours) return false;
      if (sf === "half day" && !isHalfDay) return false;
      if (sf === "incomplete" && !isIncomplete) return false;
      if (sf === "completed" && st !== 'completed') return false;
      if (sf === "overtime" && st !== 'overtime') return false;
      if (sf === "auto closed" && !isAutoClosed) return false;
      if (sf === "absent" && st !== 'absent') return false;
    }

    return true;
  });

  const handleCardClick = (targetStatus) => {
    if (statusFilter === targetStatus && targetStatus !== "ALL") {
      setStatusFilter("ALL");
    } else {
      setStatusFilter(targetStatus);
    }
    setCurrentPage(1);
  };

  const handleSendEveningReport = async () => {
    const confirm = await Swal.fire({
      title: "Send 9:30 PM Evening Report?",
      text: "This will compile today's attendance, highlight all employees who forgot to punch out (auto-closed at 9:00 PM), and email HR & Admins.",
      icon: "question",
      showCancelButton: true,
      confirmButtonColor: "#f97316",
      cancelButtonColor: "#64748b",
      confirmButtonText: "Yes, Send Report Now",
      background: "#161b22",
      color: "#f0f6fc"
    });

    if (!confirm.isConfirmed) return;

    Swal.fire({
      title: "Dispatching Attendance Report...",
      text: "Please wait while the 9:30 PM summary email is being sent to admins.",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
      background: "#161b22",
      color: "#f0f6fc"
    });

    try {
      const res = await fetch("/api/attendance/check-full-attendance?period=Evening&force=true", {
        method: "POST"
      });
      const data = await res.json();
      if (data.success) {
        Swal.fire({
          icon: "success",
          title: "Evening Report Dispatched!",
          html: `
            <div style="text-align: left; font-size: 0.9rem; line-height: 1.6;">
              <p style="margin-bottom: 8px;"><strong>Status:</strong> ${data.message || 'Report sent successfully.'}</p>
              <div style="background: rgba(255, 255, 255, 0.05); padding: 10px; border-radius: 8px;">
                <div>👥 <strong>Total Team:</strong> ${data.totalCount || 0}</div>
                <div style="color: #34d399;">✅ <strong>Present (Normal):</strong> ${data.presentCount || 0}</div>
                <div style="color: #fb923c;">⚠️ <strong>Auto Closed (Forgot Punch-Out):</strong> ${data.autoClosedCount || 0}</div>
                <div style="color: #fbbf24;">⚠️ <strong>Half Day:</strong> ${data.halfDayCount || 0}</div>
                <div style="color: #f87171;">❌ <strong>Absent:</strong> ${data.absentCount || 0}</div>
              </div>
            </div>
          `,
          background: "#161b22",
          color: "#f0f6fc"
        });
      } else {
        Swal.fire({
          icon: "error",
          title: "Dispatch Failed",
          text: data.error || data.message || "Failed to dispatch email",
          background: "#161b22",
          color: "#f0f6fc"
        });
      }
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Error",
        text: err.message || "Network error",
        background: "#161b22",
        color: "#f0f6fc"
      });
    }
  };

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, filteredRecords.length);
  const paginatedRecords = filteredRecords.slice(startIndex, endIndex);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      {/* 1. Header Banner & Title */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h1 style={{ fontSize: '1.6rem', fontWeight: '800', margin: 0, color: 'var(--text-primary, #0f172a)', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span>⏱️</span> Attendance Management & Team Logs
          </h1>
          <p style={{ color: 'var(--text-secondary, #64748b)', margin: '4px 0 0 0', fontSize: '0.9rem' }}>
            Monitor team daily attendance, work durations, break logs, and regularization approvals
          </p>
        </div>
      </div>

      {/* Employee Punch In/Out Widget (Only for non-Admin team members) */}
      {!isAdmin && <AttendanceWidget user={user} onStatusChange={() => fetchLogs()} />}

      {/* Analytics Summary Cards (Clickable filters) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "1rem" }}>
        {/* Total Logged */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("ALL")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("ALL"); }}
          style={{
            background: statusFilter === "ALL" 
              ? "linear-gradient(135deg, rgba(0, 240, 255, 0.12), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "ALL" 
              ? "1.5px solid var(--accent-cyan)" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "ALL" 
              ? "0 4px 20px rgba(0, 240, 255, 0.2)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "ALL") {
              e.currentTarget.style.borderColor = "var(--accent-cyan)";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "ALL") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to show all employee records"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", fontWeight: "600" }}>Total Logged</div>
            {statusFilter === "ALL" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "var(--accent-cyan)", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "var(--accent-cyan)", marginTop: "4px" }}>
            {summaryStats.totalRecords}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "ALL" ? "✓ Viewing all employees" : "👆 Click to view all"}
          </div>
        </div>

        {/* Present Days */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("Present")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("Present"); }}
          style={{
            background: statusFilter === "Present" 
              ? "linear-gradient(135deg, rgba(16, 185, 129, 0.15), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "Present" 
              ? "1.5px solid var(--status-resolved)" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "Present" 
              ? "0 4px 20px rgba(16, 185, 129, 0.25)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "Present") {
              e.currentTarget.style.borderColor = "var(--status-resolved)";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "Present") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to view list of present employees"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "var(--status-resolved)", fontWeight: "600" }}>Present Days</div>
            {statusFilter === "Present" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "var(--status-resolved)", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "var(--status-resolved)", marginTop: "4px" }}>
            {summaryStats.presentCount}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "Present" ? "✓ Viewing present list" : "👆 Click to view list"}
          </div>
        </div>

        {/* Late Days */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("Late")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("Late"); }}
          style={{
            background: statusFilter === "Late" 
              ? "linear-gradient(135deg, rgba(245, 158, 11, 0.15), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "Late" 
              ? "1.5px solid #f59e0b" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "Late" 
              ? "0 4px 20px rgba(245, 158, 11, 0.25)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "Late") {
              e.currentTarget.style.borderColor = "#f59e0b";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "Late") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to view list of late employees"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "#f59e0b", fontWeight: "600" }}>Late Days</div>
            {statusFilter === "Late" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "#f59e0b", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "#f59e0b", marginTop: "4px" }}>
            {summaryStats.lateCount}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "Late" ? "✓ Viewing late list" : "👆 Click to view list"}
          </div>
        </div>

        {/* Auto Closed (Forgot Punch-Out at 9:00 PM) */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("Auto Closed")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("Auto Closed"); }}
          style={{
            background: statusFilter === "Auto Closed" 
              ? "linear-gradient(135deg, rgba(249, 115, 22, 0.18), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "Auto Closed" 
              ? "1.5px solid #f97316" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "Auto Closed" 
              ? "0 4px 20px rgba(249, 115, 22, 0.25)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "Auto Closed") {
              e.currentTarget.style.borderColor = "#f97316";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "Auto Closed") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to view employees who forgot to punch out (auto-closed at 9:00 PM)"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "#f97316", fontWeight: "600" }}>Auto Closed </div>
            {statusFilter === "Auto Closed" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "#f97316", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "#f97316", marginTop: "4px" }}>
            {summaryStats.autoClosedCount || 0}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "Auto Closed" ? "✓ Viewing auto-closed list" : "👆 Forgot punch-out"}
          </div>
        </div>

        {/* Half Day */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("Half Day")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("Half Day"); }}
          style={{
            background: statusFilter === "Half Day" 
              ? "linear-gradient(135deg, rgba(236, 72, 153, 0.15), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "Half Day" 
              ? "1.5px solid #ec4899" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "Half Day" 
              ? "0 4px 20px rgba(236, 72, 153, 0.25)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "Half Day") {
              e.currentTarget.style.borderColor = "#ec4899";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "Half Day") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to view list of half day employees"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "#ec4899", fontWeight: "600" }}>Half Day</div>
            {statusFilter === "Half Day" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "#ec4899", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "#ec4899", marginTop: "4px" }}>
            {summaryStats.halfDayCount}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "Half Day" ? "✓ Viewing half day list" : "👆 Click to view list"}
          </div>
        </div>

        {/* Absent / Pending */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => handleCardClick("Absent")}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick("Absent"); }}
          style={{
            background: statusFilter === "Absent" 
              ? "linear-gradient(135deg, rgba(239, 68, 68, 0.15), rgba(0, 0, 0, 0.4))" 
              : "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: statusFilter === "Absent" 
              ? "1.5px solid var(--status-critical, #ef4444)" 
              : "1px solid var(--glass-border)",
            boxShadow: statusFilter === "Absent" 
              ? "0 4px 20px rgba(239, 68, 68, 0.25)" 
              : "0 2px 8px rgba(0, 0, 0, 0.1)",
            borderRadius: "14px",
            padding: "1.25rem",
            cursor: "pointer",
            transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            position: "relative",
            userSelect: "none"
          }}
          onMouseEnter={(e) => {
            if (statusFilter !== "Absent") {
              e.currentTarget.style.borderColor = "var(--status-critical, #ef4444)";
              e.currentTarget.style.transform = "translateY(-2px)";
            }
          }}
          onMouseLeave={(e) => {
            if (statusFilter !== "Absent") {
              e.currentTarget.style.borderColor = "var(--glass-border)";
              e.currentTarget.style.transform = "translateY(0)";
            }
          }}
          title="Click to view list of absent/pending employees"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "0.8rem", color: "var(--status-critical, #ef4444)", fontWeight: "600" }}>Absent / Pending</div>
            {statusFilter === "Absent" && (
              <span style={{ fontSize: "0.68rem", fontWeight: "700", color: "#fff", background: "var(--status-critical, #ef4444)", padding: "2px 8px", borderRadius: "10px" }}>
                Active
              </span>
            )}
          </div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "var(--status-critical, #ef4444)", marginTop: "4px" }}>
            {summaryStats.absentCount}
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
            {statusFilter === "Absent" ? "✓ Viewing absent list" : "👆 Click to view list"}
          </div>
        </div>

        {/* Total Work Hours */}
        <div
          style={{
            background: "var(--bg-secondary)",
            backdropFilter: "blur(20px)",
            border: "1px solid var(--glass-border)",
            borderRadius: "14px",
            padding: "1.25rem",
            userSelect: "none"
          }}
        >
          <div style={{ fontSize: "0.8rem", color: "var(--accent-purple)", fontWeight: "600" }}>Total Work Hours</div>
          <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "var(--accent-purple)", marginTop: "4px", lineHeight: 1 }}>
            {Math.floor(summaryStats.totalNetMinutes / 60)}<span style={{ fontSize: "1rem", fontWeight: "600" }}>h </span>
            {summaryStats.totalNetMinutes % 60}<span style={{ fontSize: "1rem", fontWeight: "600" }}>m</span>
          </div>
          <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "6px" }}>
            Cumulative duration
          </div>
        </div>
      </div>

      {/* Main Table Section */}
      <div
        style={{
          background: "var(--bg-secondary)",
          backdropFilter: "blur(20px)",
          border: "1px solid var(--glass-border)",
          borderRadius: "16px",
          overflow: "hidden",
          }}
      >
        {/* Filter Toolbar */}
        <div
          style={{
            padding: "1.25rem 1.5rem",
            borderBottom: "1px solid var(--glass-border)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "1rem"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            {/* Period Type Selector */}
            <div>
              <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                Filter Period
              </label>
              <div style={{ display: "flex", background: "rgba(0, 0, 0, 0.2)", borderRadius: "8px", padding: "2px", border: "1px solid var(--glass-border)", flexWrap: "wrap" }}>
                {["all", "monthly", "daily", "weekly", "yearly", "custom"].map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setFilterType(type)}
                    style={{
                      padding: "6px 12px",
                      borderRadius: "6px",
                      background: filterType === type ? "var(--accent-purple)" : "transparent",
                      color: filterType === type ? "#fff" : "var(--text-secondary)",
                      border: "none",
                      fontSize: "0.8rem",
                      fontWeight: "600",
                      cursor: "pointer",
                      textTransform: "capitalize",
                      transition: "all 0.2s"
                    }}
                  >
                    {type}
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Date Range Picker */}
            {filterType === "custom" && (
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    From Date 📅
                  </label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    style={{
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "var(--bg-secondary)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem",
                      fontFamily: "var(--font-main)"
                    }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    To Date 📅
                  </label>
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    style={{
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "var(--bg-secondary)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem",
                      fontFamily: "var(--font-main)"
                    }}
                  />
                </div>
              </div>
            )}

            {/* Daily Picker */}
            {filterType === "daily" && (
              <div>
                <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                  Select Date
                </label>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  style={{
                    padding: "8px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--glass-border)",
                    background: "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    fontSize: "0.85rem",
                    fontFamily: "var(--font-main)"
                  }}
                />
              </div>
            )}

            {/* Weekly Picker */}
            {filterType === "weekly" && (
              <div>
                <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                  Select Week (via Date)
                </label>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <input
                    type="date"
                    value={selectedWeekDate}
                    onChange={(e) => setSelectedWeekDate(e.target.value)}
                    style={{
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "var(--bg-secondary)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem",
                      fontFamily: "var(--font-main)"
                    }}
                  />
                  {selectedWeekDate && (
                    <span style={{
                      fontSize: "0.8rem",
                      color: "var(--accent-cyan)",
                      background: "rgba(0, 240, 255, 0.08)",
                      border: "1px solid rgba(0, 240, 255, 0.2)",
                      padding: "6px 14px",
                      borderRadius: "20px",
                      fontWeight: "600",
                      whiteSpace: "nowrap",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px"
                    }}>
                      📅 {getWeekRange(selectedWeekDate).startDate} to {getWeekRange(selectedWeekDate).endDate}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Monthly Picker */}
            {filterType === "monthly" && (
              <div>
                <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                  Select Month
                </label>
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  style={{
                    padding: "8px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--glass-border)",
                    background: "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    fontSize: "0.85rem",
                    fontFamily: "var(--font-main)"
                  }}
                />
              </div>
            )}

            {/* Yearly Picker */}
            {filterType === "yearly" && (
              <div>
                <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                  Select Year
                </label>
                <input
                  type="number"
                  min="2020"
                  max="2100"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  style={{
                    padding: "8px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--glass-border)",
                    background: "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    fontSize: "0.85rem",
                    fontFamily: "var(--font-main)",
                    width: "90px"
                  }}
                />
              </div>
            )}

            <div>
              <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                Status
              </label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setCurrentPage(1);
                }}
                style={{
                  padding: "8px 12px",
                  borderRadius: "8px",
                  border: "1px solid var(--glass-border)",
                  background: "rgba(0, 0, 0, 0.3)",
                  color: "var(--text-primary)",
                  fontSize: "0.85rem",
                  fontFamily: "var(--font-main)"
                }}
              >
                <option value="ALL">All Statuses</option>
                <option value="Present">Present</option>
                <option value="Absent">Absent</option>
                <option value="Late">Late</option>
                <option value="Short Hours">Short Hours</option>
                <option value="Half Day">Half Day</option>
                <option value="Incomplete">Incomplete</option>
                <option value="Completed">Completed</option>
                <option value="Overtime">Overtime</option>
                <option value="Auto Closed">Auto Closed</option>
              </select>
            </div>

            <div>
              <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                Search Logs
              </label>
              <input
                type="text"
                placeholder={isAdmin ? "Search name, ID, date..." : "Search date, status, notes..."}
                value={searchEmployee}
                onChange={(e) => setSearchEmployee(e.target.value)}
                style={{
                  padding: "8px 12px",
                  borderRadius: "8px",
                  border: "1px solid var(--glass-border)",
                  background: "rgba(0, 0, 0, 0.3)",
                  color: "var(--text-primary)",
                  fontSize: "0.85rem",
                  fontFamily: "var(--font-main)",
                  minWidth: "160px"
                }}
              />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <button
              onClick={exportToCSV}
              className="btn-secondary"
              style={{
                padding: "8px 14px",
                fontSize: "0.85rem",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px"
              }}
            >
              <FiDownload /> Export CSV
            </button>

            {isAdmin && (
              <button
                onClick={() => {
                  setRegData({
                    recordId: "",
                    employeeId: "",
                    employeeName: "",
                    date: new Date().toISOString().split("T")[0],
                    punchInTime: "",
                    punchOutTime: "",
                    status: "Present",
                    reason: "",
                    remarks: "",
                  });
                  setShowRegModal(true);
                }}
                className="btn-primary"
                style={{
                  padding: "8px 14px",
                  fontSize: "0.85rem",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px"
                }}
              >
                <FiPlus /> Regularize / Add Log
              </button>
            )}

            {isAdmin && (
              <a
                href="/kiosk"
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary"
                style={{
                  padding: "8px 14px",
                  fontSize: "0.85rem",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  textDecoration: "none",
                  background: "rgba(59, 130, 246, 0.15)",
                  color: "var(--accent-cyan)",
                  border: "1px solid rgba(59, 130, 246, 0.3)"
                }}
              >
                🪪 Open Entrance Kiosk
              </a>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={handleSendEveningReport}
                className="btn-secondary"
                style={{
                  padding: "8px 14px",
                  fontSize: "0.85rem",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  background: "rgba(249, 115, 22, 0.15)",
                  color: "#f97316",
                  border: "1px solid rgba(249, 115, 22, 0.35)",
                  cursor: "pointer"
                }}
                title="Send Evening Attendance & 9:00 PM Auto-Close Report Email on-demand"
              >
                🌙 Send 9:30 PM Report
              </button>
            )}
          </div>
        </div>

        {/* Table Content */}
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "0.88rem" }}>
            <thead>
              <tr style={{ background: "rgba(255, 255, 255, 0.03)", borderBottom: "1px solid var(--glass-border)" }}>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Date</th>
                {isAdmin && <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Employee</th>}
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Punch In</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Morning Status</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Punch Out</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Status</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Break Time</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)" }}>Net / Current Work</th>
                <th style={{ padding: "12px 16px", fontSize: "0.75rem", textTransform: "uppercase", color: "var(--text-secondary)", textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={isAdmin ? 9 : 8} style={{ padding: "2.5rem", textAlign: "center", color: "var(--text-secondary)", fontStyle: "italic" }}>
                    Loading attendance records...
                  </td>
                </tr>
              ) : filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 9 : 8} style={{ padding: "2.5rem", textAlign: "center", color: "var(--text-secondary)", fontStyle: "italic" }}>
                    No attendance records found for this period.
                  </td>
                </tr>
              ) : (
                paginatedRecords.map((r) => {
                  const rowSt = (r.status || "").toLowerCase().trim();
                  const rowRem = (r.remarks || "").toLowerCase();
                  const isActiveWorking = Boolean(r.punchInTime && !r.punchOutTime && rowSt !== "absent" && !rowSt.includes("leave") && !r.isVirtual);
                  let _netMins = Number(r.netWorkMinutes || 0);
                  if (isActiveWorking) {
                    const liveNowIso = getIstTimeInfo(nowTick).timeIso;
                    const liveTotal = getMinutesBetween(r.punchInTime, liveNowIso);
                    _netMins = Math.max(0, liveTotal - Number(r.totalBreakMinutes || 0));
                  }
                  const _netH = Math.floor(_netMins / 60);
                  const _netM = _netMins % 60;
                  const netDisplay = `${_netH}h ${_netM}m`;
                  const isAutoClosedRow = r.status === 'Auto Closed' || (r.remarks && (r.remarks.toLowerCase().includes('auto punched-out') || r.remarks.toLowerCase().includes('auto closed')));
                  const inTimeStr = r.punchInTime ? formatIstTime(r.punchInTime) : '-';
                  const outTimeStr = r.punchOutTime ? formatIstTime(r.punchOutTime) : (r.punchInTime ? 'Active' : '-');

                  let rowIsHalfDayArrival = Boolean(r.isHalfDayArrival);
                  let rowIsLate = false;
                  if (rowSt !== "absent" && !rowSt.includes("leave")) {
                    if (r.punchInTime) {
                      try {
                        const pInfo = getIstTimeInfo(r.punchInTime);
                        rowIsHalfDayArrival = Boolean(pInfo.isHalfDayArrival);
                        rowIsLate = Boolean(pInfo.isLate) && !rowIsHalfDayArrival;
                      } catch (e) {
                        rowIsLate = !rowIsHalfDayArrival && (Boolean(r.isLate) || rowSt.includes("late") || rowRem.includes("late"));
                      }
                    } else {
                      rowIsLate = !rowIsHalfDayArrival && (Boolean(r.isLate) || rowSt.includes("late") || rowRem.includes("late"));
                    }
                  }
                  const morningStatus = r.morningStatus || (
                    rowSt === "absent"
                      ? "Absent"
                      : rowSt.includes("leave")
                        ? "On Leave"
                        : !r.punchInTime
                          ? "Not Punched In"
                          : rowIsHalfDayArrival
                            ? "Half Day"
                            : rowIsLate
                              ? "Late"
                              : "On Time"
                  );
                  const displayWorkStatus = isActiveWorking && r.status === "Late"
                    ? (r.breakStatus === "On Break" ? "On Break" : (rowIsHalfDayArrival ? "Half Day" : "Working"))
                    : r.status;

                  return (
                    <tr 
                      key={r.id}
                      style={{ 
                        borderBottom: "1px solid var(--glass-border)", 
                        background: isAutoClosedRow ? "rgba(249, 115, 22, 0.04)" : "transparent",
                        transition: "background 0.2s" 
                      }}
                      onMouseEnter={(e) => e.currentTarget.style.background = isAutoClosedRow ? "rgba(249, 115, 22, 0.08)" : "rgba(255, 255, 255, 0.02)"}
                      onMouseLeave={(e) => e.currentTarget.style.background = isAutoClosedRow ? "rgba(249, 115, 22, 0.04)" : "transparent"}
                    >
                      <td style={{ padding: "14px 16px", fontFamily: "monospace", fontWeight: "600", color: "var(--text-primary)" }}>
                        {r.date}
                      </td>
                      {isAdmin && (
                        <td style={{ padding: "14px 16px" }}>
                          <div style={{ fontWeight: "600", color: "var(--text-primary)" }}>{r.employeeName}</div>
                          <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontFamily: "monospace" }}>{r.employeeId}</div>
                        </td>
                      )}
                      <td style={{ padding: "14px 16px", fontFamily: "monospace" }}>
                        <div>{inTimeStr}</div>
                        {r.punchSource && r.punchSource !== "WEB" && (
                          <div style={{
                            display: "inline-block",
                            marginTop: "3px",
                            fontSize: "0.68rem",
                            padding: "2px 6px",
                            borderRadius: "4px",
                            background: r.punchSource === "QR_CARD" ? "rgba(16, 185, 129, 0.15)" : (r.punchSource === "BIOMETRIC" || r.punchSource === "ESP32_BIOMETRIC") ? "rgba(168, 85, 247, 0.15)" : "rgba(59, 130, 246, 0.15)",
                            color: r.punchSource === "QR_CARD" ? "#34d399" : (r.punchSource === "BIOMETRIC" || r.punchSource === "ESP32_BIOMETRIC") ? "#c084fc" : "#60a5fa",
                            fontWeight: 600,
                            letterSpacing: "0.3px"
                          }}>
                            {r.punchSource === "QR_CARD" ? "🪪 QR Card" : (r.punchSource === "BIOMETRIC" || r.punchSource === "ESP32_BIOMETRIC") ? "🏷️ Biometric" : "📱 Mobile"}
                          </div>
                        )}
                        {r.punchInLatitude && (
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${r.punchInLatitude},${r.punchInLongitude}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontSize: "0.72rem", color: "var(--accent-cyan)", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "2px", marginTop: "4px" }}
                            title={`Lat: ${r.punchInLatitude}, Lng: ${r.punchInLongitude}`}
                          >
                            📍 Map Pin
                          </a>
                        )}
                      </td>
                      <td style={{ padding: "14px 16px" }}>
                        <span
                          style={{
                            padding: "4px 10px",
                            borderRadius: "20px",
                            fontSize: "0.75rem",
                            fontWeight: "700",
                            background:
                              morningStatus === "On Time" ? "rgba(16, 185, 129, 0.15)" :
                              morningStatus === "Late" ? "rgba(245, 158, 11, 0.15)" :
                              morningStatus === "Half Day" ? "rgba(236, 72, 153, 0.15)" :
                              morningStatus === "On Leave" ? "rgba(59, 130, 246, 0.15)" :
                              "rgba(239, 68, 68, 0.15)",
                            color:
                              morningStatus === "On Time" ? "var(--status-resolved)" :
                              morningStatus === "Late" ? "#f59e0b" :
                              morningStatus === "Half Day" ? "#ec4899" :
                              morningStatus === "On Leave" ? "#60a5fa" :
                              "var(--status-critical)",
                            border:
                              morningStatus === "On Time" ? "1px solid rgba(16, 185, 129, 0.3)" :
                              morningStatus === "Late" ? "1px solid rgba(245, 158, 11, 0.3)" :
                              morningStatus === "Half Day" ? "1px solid rgba(236, 72, 153, 0.3)" :
                              morningStatus === "On Leave" ? "1px solid rgba(59, 130, 246, 0.3)" :
                              "1px solid rgba(239, 68, 68, 0.3)"
                          }}
                          title={morningStatus === "Half Day" ? "Punched in after 01:30 PM IST (Half Day)" : morningStatus === "Late" ? "Punched in between 09:41 AM – 01:30 PM IST" : morningStatus === "On Time" ? "Punched in on or before 09:40 AM IST" : ""}
                        >
                          {morningStatus}
                        </span>
                      </td>
                      <td style={{ padding: "14px 16px", fontFamily: "monospace" }}>
                        <div>{outTimeStr}</div>
                        {isAutoClosedRow && (
                          <div style={{
                            display: "inline-block",
                            marginTop: "3px",
                            fontSize: "0.68rem",
                            padding: "2px 6px",
                            borderRadius: "4px",
                            background: "rgba(249, 115, 22, 0.15)",
                            color: "#f97316",
                            fontWeight: 600,
                            letterSpacing: "0.3px"
                          }}>
                             9:00 PM
                          </div>
                        )}
                        {r.punchOutLatitude && (
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${r.punchOutLatitude},${r.punchOutLongitude}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontSize: "0.72rem", color: "var(--accent-cyan)", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "2px", marginTop: "4px" }}
                            title={`Lat: ${r.punchOutLatitude}, Lng: ${r.punchOutLongitude}`}
                          >
                            📍 Map Pin
                          </a>
                        )}
                      </td>
                    <td style={{ padding: "14px 16px" }}>
                      {isAutoClosedRow ? (
                        <>
                          <span
                            style={{
                              padding: "4px 10px",
                              borderRadius: "20px",
                              fontSize: "0.75rem",
                              fontWeight: "700",
                              background: "rgba(249, 115, 22, 0.15)",
                              color: "#f97316",
                              border: "1px solid rgba(249, 115, 22, 0.35)",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px"
                            }}
                          >
                            Auto Closed
                          </span>
                          <span style={{ display: "block", fontSize: "0.7rem", color: "#fb923c", marginTop: "3px", fontWeight: "600" }}>
                            Forgot Punch-Out
                          </span>
                        </>
                      ) : (
                        <span
                          style={{
                            padding: "4px 10px",
                            borderRadius: "20px",
                            fontSize: "0.75rem",
                            fontWeight: "700",
                            background: 
                              displayWorkStatus === "Late" || displayWorkStatus === "Incomplete" || displayWorkStatus === "On Break" ? "rgba(245, 158, 11, 0.15)" :
                              (displayWorkStatus === "Short Hours" || displayWorkStatus === "Half Day" || displayWorkStatus === "Absent") ? "rgba(239, 68, 68, 0.15)" :
                              displayWorkStatus === "Overtime" ? "rgba(139, 92, 246, 0.15)" : "rgba(16, 185, 129, 0.15)",
                            color:
                              displayWorkStatus === "Late" || displayWorkStatus === "Incomplete" || displayWorkStatus === "On Break" ? "#f59e0b" :
                              (displayWorkStatus === "Short Hours" || displayWorkStatus === "Half Day" || displayWorkStatus === "Absent") ? "var(--status-critical)" :
                              displayWorkStatus === "Overtime" ? "var(--accent-purple)" : "var(--status-resolved)",
                            border:
                              displayWorkStatus === "Late" || displayWorkStatus === "Incomplete" || displayWorkStatus === "On Break" ? "1px solid rgba(245, 158, 11, 0.3)" :
                              (displayWorkStatus === "Short Hours" || displayWorkStatus === "Half Day" || displayWorkStatus === "Absent") ? "1px solid rgba(239, 68, 68, 0.3)" :
                              displayWorkStatus === "Overtime" ? "1px solid rgba(139, 92, 246, 0.3)" : "1px solid rgba(16, 185, 129, 0.3)"
                          }}
                        >
                          {displayWorkStatus}
                        </span>
                      )}
                      {r.modifiedBy && (
                        <span style={{ display: "block", fontSize: "0.7rem", color: "var(--text-muted)", marginTop: "2px" }}>
                          Modified by {r.modifiedBy}
                        </span>
                      )}
                    </td>
                      <td style={{ padding: "14px 16px", fontFamily: "monospace", color: "var(--text-secondary)" }}>
                        {r.totalBreakMinutes || 0} mins
                      </td>
                      <td style={{ padding: "14px 16px", fontFamily: "monospace", fontWeight: "700", color: isActiveWorking ? "#10b981" : "var(--accent-cyan)" }}>
                        <div>{netDisplay}</div>
                        {isActiveWorking && (
                          <span style={{ display: "inline-block", fontSize: "0.68rem", color: "#10b981", marginTop: "2px", fontWeight: "700" }}>
                            ● Current Work
                          </span>
                        )}
                      </td>
                      <td style={{ padding: "14px 16px", textAlign: "right" }}>
                        {isAdmin && (
                          <div style={{ display: "inline-flex", gap: "6px", alignItems: "center" }}>
                            <button
                              onClick={() => {
                                const isVirtual = r.isVirtual || (r.id && r.id.startsWith('virtual_'));
                                setRegData({
                                  recordId: isVirtual ? "" : r.id,
                                  employeeId: r.employeeId,
                                  employeeName: r.employeeName,
                                  date: r.date,
                                  punchInTime: r.punchInTime ? r.punchInTime.substring(0, 16) : "",
                                  punchOutTime: r.punchOutTime ? r.punchOutTime.substring(0, 16) : "",
                                  status: r.status === 'Absent' ? 'Present' : r.status,
                                  reason: "",
                                  remarks: r.remarks || "",
                                });
                                setShowRegModal(true);
                              }}
                              className="btn-secondary"
                              style={{ padding: "4px 10px", fontSize: "0.75rem" }}
                            >
                              {r.status === 'Absent' ? 'Regularize' : 'Edit'}
                            </button>

                            {!(r.isVirtual || (r.id && r.id.startsWith('virtual_'))) && (
                              <button
                                onClick={async () => {
                                  const confirm = await Swal.fire({
                                    title: "Delete Attendance Record?",
                                    text: `Delete attendance log for ${r.employeeName} on ${r.date}? This cannot be undone.`,
                                    icon: "warning",
                                    showCancelButton: true,
                                    confirmButtonColor: "#ef4444",
                                    cancelButtonColor: "#64748b",
                                    confirmButtonText: "Yes, Delete Record"
                                  });
                                  if (confirm.isConfirmed) {
                                    try {
                                      const res = await fetch(`/api/attendance/list?id=${encodeURIComponent(r.id)}`, {
                                        method: "DELETE"
                                      });
                                      const d = await res.json();
                                      if (d.success) {
                                        Swal.fire({
                                          icon: "success",
                                          title: "Deleted",
                                          text: "Attendance record deleted.",
                                          timer: 1500,
                                          showConfirmButton: false
                                        });
                                        fetchLogs();
                                      } else {
                                        Swal.fire({ icon: "error", title: "Failed", text: d.error || d.message || "Failed to delete" });
                                      }
                                    } catch (err) {
                                      Swal.fire({ icon: "error", title: "Error", text: err.message || "Server error" });
                                    }
                                  }
                                }}
                                title="Delete Record (Superadmin)"
                                style={{
                                  background: "rgba(239, 68, 68, 0.12)",
                                  border: "1px solid rgba(239, 68, 68, 0.3)",
                                  color: "#ef4444",
                                  padding: "4px 8px",
                                  borderRadius: "6px",
                                  cursor: "pointer",
                                  fontSize: "0.75rem",
                                  fontWeight: 600
                                }}
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar - Automatically shows after 10 records */}
        {filteredRecords.length > 10 && (
          <div
            className="pagination-controls"
            style={{
              padding: "1rem 1.5rem",
              borderTop: "1px solid var(--glass-border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "12px",
              background: "rgba(0, 0, 0, 0.15)"
            }}
          >
            <div style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: "500" }}>
              Showing <strong style={{ color: "var(--text-primary)" }}>{startIndex + 1}</strong> to{" "}
              <strong style={{ color: "var(--text-primary)" }}>{endIndex}</strong> of{" "}
              <strong style={{ color: "var(--text-primary)" }}>{filteredRecords.length}</strong> attendance records
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                style={{
                  padding: "6px 14px",
                  fontSize: "0.82rem",
                  opacity: safePage <= 1 ? 0.5 : 1,
                  cursor: safePage <= 1 ? "not-allowed" : "pointer"
                }}
              >
                ← Previous
              </button>

              <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: "600" }}>
                Page {safePage} of {totalPages}
              </span>

              <button
                type="button"
                className="btn-secondary"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                style={{
                  padding: "6px 14px",
                  fontSize: "0.82rem",
                  opacity: safePage >= totalPages ? 0.5 : 1,
                  cursor: safePage >= totalPages ? "not-allowed" : "pointer"
                }}
              >
                Next →
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Admin Regularization Modal */}
      {showRegModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "rgba(0, 0, 0, 0.75)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            zIndex: 9999,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1rem"
          }}
          onClick={() => setShowRegModal(false)}
        >
          <div
            style={{
              background: "var(--bg-secondary)",
              border: "1px solid var(--glass-border)",
              borderRadius: "16px",
              padding: "1.5rem",
              maxWidth: "520px",
              width: "100%",
                            color: "var(--text-primary)"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
              <h3 style={{ fontSize: "1.1rem", fontWeight: "700", margin: 0, color: "var(--accent-cyan)" }}>
                {regData.recordId ? "Edit / Regularize Attendance Log" : "Add Manual Attendance Log"}
              </h3>
              <button
                onClick={() => setShowRegModal(false)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer", display: "flex", alignItems: "center" }}
              >
                <FiX />
              </button>
            </div>
            <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "1rem" }}>
              All manual changes will be permanently logged with your admin username.
            </p>

            <form onSubmit={handleRegularizeSubmit} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Employee ID *
                  </label>
                  <input
                    type="text"
                    required
                    value={regData.employeeId}
                    onChange={(e) => setRegData({ ...regData, employeeId: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Employee Name
                  </label>
                  <input
                    type="text"
                    value={regData.employeeName}
                    onChange={(e) => setRegData({ ...regData, employeeName: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  />
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={regData.date}
                    onChange={(e) => setRegData({ ...regData, date: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Status
                  </label>
                  <select
                    value={regData.status}
                    onChange={(e) => setRegData({ ...regData, status: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  >
                    <option value="Present">Present</option>
                    <option value="Absent">Absent</option>
                    <option value="Late">Late</option>
                    <option value="Short Hours">Short Hours</option>
                    <option value="Half Day">Half Day</option>
                    <option value="Incomplete">Incomplete</option>
                    <option value="Completed">Completed</option>
                    <option value="Overtime">Overtime</option>
                  </select>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Punch In Time *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={regData.punchInTime}
                    onChange={(e) => setRegData({ ...regData, punchInTime: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                    Punch Out Time
                  </label>
                  <input
                    type="datetime-local"
                    value={regData.punchOutTime}
                    onChange={(e) => setRegData({ ...regData, punchOutTime: e.target.value })}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--glass-border)",
                      background: "rgba(0, 0, 0, 0.3)",
                      color: "var(--text-primary)",
                      fontSize: "0.85rem"
                    }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: "0.75rem", fontWeight: "600", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
                  Reason for Adjustment *
                </label>
                <textarea
                  required
                  rows={3}
                  placeholder="e.g. Employee forgot to punch in due to network outage..."
                  value={regData.reason}
                  onChange={(e) => setRegData({ ...regData, reason: e.target.value })}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--glass-border)",
                    background: "rgba(0, 0, 0, 0.3)",
                    color: "var(--text-primary)",
                    fontSize: "0.85rem",
                    fontFamily: "var(--font-main)"
                  }}
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "10px", marginTop: "0.5rem" }}>
                <button
                  type="button"
                  onClick={() => setShowRegModal(false)}
                  className="btn-secondary"
                  style={{ padding: "8px 16px", fontSize: "0.85rem" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={regSubmitting}
                  className="btn-primary"
                  style={{ padding: "8px 16px", fontSize: "0.85rem" }}
                >
                  {regSubmitting ? "Saving..." : "Save Regularization"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
