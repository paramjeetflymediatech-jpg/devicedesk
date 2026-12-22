import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { initialSystems, initialEmployees, initialTickets, initialDepartments } from '../../data.js';

// Coerce undefined → null so MySQL2 doesn't throw "undefined bind param"
const n = v => (v === undefined ? null : v);

function getDbEnv(key, fallback = '') {
  if (process.env[key] && process.env[key].trim() !== '') {
    return process.env[key].trim();
  }
  try {
    const fsSync = require('fs');
    const pathSync = require('path');
    const envPath = pathSync.resolve(process.cwd(), '.env.local');
    if (fsSync.existsSync(envPath)) {
      const content = fsSync.readFileSync(envPath, 'utf8');
      const lines = content.split('\n');
      for (const line of lines) {
        const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
        if (match && match[1] === key) {
          let val = match[2] || '';
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          return val.trim();
        }
      }
    }
  } catch (e) {}
  return fallback;
}

export function getPool() {
  if (!global.mysqlPool) {
    global.mysqlPool = mysql.createPool({
      host:     getDbEnv('DB_HOST', 'localhost'),
      port:     parseInt(getDbEnv('DB_PORT', '3306')),
      user:     getDbEnv('DB_USER', 'root'),
      password: getDbEnv('DB_PASS', getDbEnv('DB_PASSWORD', 'Root@123')),
      database: getDbEnv('DB_NAME', 'system_tracking'),
      timezone: '+05:30',
      dateStrings: true,
      waitForConnections: true,
      connectionLimit: 10,
      maxIdle: 10,
      idleTimeout: 60000,
      queueLimit: 0,
      connectTimeout: 20000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
    });
  }
  return global.mysqlPool;
}

const DB_SCHEMA_VERSION = 'v2026_12_22_1';

function isTransientNetworkError(err) {
  const code = err?.code || '';
  return (
    code === 'ER_NET_READ_INTERRUPTED' ||
    code === 'ER_NET_WRITE_INTERRUPTED' ||
    code === 'PROTOCOL_CONNECTION_LOST' ||
    code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE'
  );
}

async function initializeDatabase(db) {
  // Fast-path: if schema version is already applied in db_meta, skip redundant 200+ DDL locks
  try {
    const [verRows] = await db.execute("SELECT meta_value FROM db_meta WHERE meta_key = 'schema_version' LIMIT 1");
    if (verRows?.[0]?.meta_value === DB_SCHEMA_VERSION) {
      return;
    }
  } catch (e) {
    // Table may not exist yet on first run — proceed with full initialization
  }

  // Create tables if they don't exist
  await db.execute(`
    CREATE TABLE IF NOT EXISTS employees (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(150) UNIQUE,
      password VARCHAR(255),
      role VARCHAR(100),
      department VARCHAR(100),
      ticketLimit INT DEFAULT 5,
      status VARCHAR(20) DEFAULT 'Active'
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS systems (
      id VARCHAR(50) PRIMARY KEY,
      systemNumber VARCHAR(50) UNIQUE,
      cpu VARCHAR(100),
      gpu VARCHAR(100),
      ram VARCHAR(50),
      storage VARCHAR(50),
      os VARCHAR(100),
      model VARCHAR(100),
      assignedTo VARCHAR(50),
      status VARCHAR(50),
      remarks TEXT
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS tickets (
      id VARCHAR(50) PRIMARY KEY,
      title VARCHAR(255),
      description TEXT,
      category VARCHAR(100),
      severity VARCHAR(50),
      status VARCHAR(50),
      systemId VARCHAR(50),
      systemNumber VARCHAR(50),
      raisedBy VARCHAR(50),
      raisedByName VARCHAR(100),
      createdAt VARCHAR(50),
      startedAt VARCHAR(50),
      resolvedAt VARCHAR(50),
      resolutionRemarks TEXT
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS assignment_history (
      id VARCHAR(100) PRIMARY KEY,
      employeeId VARCHAR(50),
      systemId VARCHAR(50),
      systemNumber VARCHAR(50),
      action VARCHAR(255),
      timestamp VARCHAR(50),
      assignedBy VARCHAR(100) DEFAULT 'System'
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS company_credentials (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_name VARCHAR(255) NOT NULL,
      website_url VARCHAR(500) DEFAULT NULL,
      admin_url VARCHAR(500) DEFAULT NULL,
      admin_name VARCHAR(255) DEFAULT NULL,
      admin_email VARCHAR(255) DEFAULT NULL,
      admin_phone VARCHAR(100) DEFAULT NULL,
      username VARCHAR(255) NOT NULL,
      password VARCHAR(255) NOT NULL,
      platform VARCHAR(100) DEFAULT 'WordPress',
      status VARCHAR(50) DEFAULT 'Active',
      notes TEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS crm_team_members (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      password VARCHAR(255) NOT NULL,
      phone VARCHAR(50) DEFAULT NULL,
      access_type ENUM('all', 'specific') DEFAULT 'specific',
      assigned_companies TEXT DEFAULT NULL,
      status ENUM('active', 'inactive') DEFAULT 'active',
      role VARCHAR(50) DEFAULT 'crm_agent',
      avatar VARCHAR(500) DEFAULT NULL,
      notes TEXT DEFAULT NULL,
      last_login TIMESTAMP NULL DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS app_system_flags (
      flag_key VARCHAR(64) PRIMARY KEY,
      flag_value VARCHAR(255) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  // Biometric Attendance Terminal (ESP32 + R307)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_devices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      device_id VARCHAR(50) NOT NULL UNIQUE,
      name VARCHAR(100) NOT NULL,
      location VARCHAR(100) DEFAULT 'Main Office Entrance',
      api_key VARCHAR(100) NOT NULL,
      is_active TINYINT DEFAULT 1,
      last_seen_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS fingerprint_mappings (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      device_id VARCHAR(50) NOT NULL,
      fingerprint_slot INT NOT NULL,
      is_active TINYINT DEFAULT 1,
      enrolled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_device_slot (device_id, fingerprint_slot),
      INDEX idx_emp (employee_id)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_scan_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      event_id VARCHAR(100) UNIQUE,
      device_id VARCHAR(50) NOT NULL,
      fingerprint_slot INT NULL,
      employee_id VARCHAR(50) NULL,
      action VARCHAR(50) NOT NULL,
      message TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_device_time (device_id, created_at),
      INDEX idx_emp_time (employee_id, created_at)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_commands (
      id INT AUTO_INCREMENT PRIMARY KEY,
      device_id VARCHAR(50) NOT NULL,
      command VARCHAR(50) NOT NULL,
      fingerprint_slot INT NULL,
      employee_id VARCHAR(50) NULL,
      status VARCHAR(20) DEFAULT 'PENDING',
      result_message TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_device_status (device_id, status)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_lab_attendance (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      device_id VARCHAR(50) NOT NULL,
      fingerprint_slot INT NOT NULL,
      attendance_date VARCHAR(20) NOT NULL,
      in_time DATETIME NOT NULL,
      out_time DATETIME NULL,
      duration_minutes INT DEFAULT 0,
      status VARCHAR(20) DEFAULT 'IN_LAB',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_emp_date (employee_id, attendance_date)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_room_attendance (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      device_id VARCHAR(50) NOT NULL,
      fingerprint_slot INT NOT NULL,
      attendance_date VARCHAR(20) NOT NULL,
      punch_type VARCHAR(20) NOT NULL,
      punch_time DATETIME NOT NULL,
      punch_number INT DEFAULT 1,
      duration_minutes INT DEFAULT NULL,
      session_id VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_emp_date (employee_id, attendance_date),
      INDEX idx_date (attendance_date),
      INDEX idx_punch_time (punch_time)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS biometric_door_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id VARCHAR(100) UNIQUE,
      employee_id VARCHAR(50) NOT NULL,
      device_id VARCHAR(50) NOT NULL,
      fingerprint_slot INT NOT NULL,
      attendance_date VARCHAR(20) NOT NULL,
      in_time DATETIME NOT NULL,
      out_time DATETIME NULL,
      duration_minutes INT DEFAULT 0,
      status VARCHAR(20) DEFAULT 'INSIDE',
      session_number INT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_emp_date (employee_id, attendance_date),
      INDEX idx_status (status)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS team_grievances (
      id INT AUTO_INCREMENT PRIMARY KEY,
      reporter_id VARCHAR(50) NOT NULL,
      reported_against_id VARCHAR(50) NULL,
      category VARCHAR(50) NOT NULL,
      severity VARCHAR(20) DEFAULT 'MEDIUM',
      subject VARCHAR(255) NOT NULL,
      description TEXT NOT NULL,
      is_anonymous TINYINT DEFAULT 0,
      status VARCHAR(30) DEFAULT 'SUBMITTED',
      hr_notes TEXT NULL,
      reviewed_by VARCHAR(50) NULL,
      reviewed_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_reporter (reporter_id),
      INDEX idx_target (reported_against_id),
      INDEX idx_status (status)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci
  `);

  try {
    const [existingDev] = await db.execute('SELECT id FROM biometric_devices WHERE device_id = ?', ['DEVICE001']);
    if (existingDev.length === 0) {
      await db.execute(
        'INSERT INTO biometric_devices (device_id, name, location, api_key, is_active) VALUES (?, ?, ?, ?, ?)',
        ['DEVICE001', 'Main Office Entrance Terminal', 'Main Office Entrance', 'flymedia_esp32_key_2026', 1]
      );
    }
  } catch (e) {}

  // Auto-harmonize column collations with employees.id to prevent ER_CANT_AGGREGATE_2COLLATIONS
  try {
    const [empCol] = await db.query(`
      SELECT COLLATION_NAME 
      FROM information_schema.columns 
      WHERE table_schema = DATABASE() AND table_name = 'employees' AND column_name = 'id'
    `);
    const targetCollation = empCol[0]?.COLLATION_NAME || 'utf8mb4_general_ci';

    await db.query(`ALTER TABLE biometric_commands MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE fingerprint_mappings MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE biometric_scan_logs MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE biometric_lab_attendance MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE biometric_room_attendance MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE biometric_door_sessions MODIFY employee_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE team_grievances MODIFY reporter_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE team_grievances MODIFY reported_against_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
    await db.query(`ALTER TABLE team_grievances MODIFY reviewed_by VARCHAR(50) CHARACTER SET utf8mb4 COLLATE ${targetCollation}`).catch(() => {});
  } catch (e) {}

  // Alter tables if columns do not exist
  try {
    await db.execute(`ALTER TABLE client_notes ADD COLUMN tl_reply TEXT DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE assignment_history ADD COLUMN assignedBy VARCHAR(100) DEFAULT 'System'`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE systems ADD COLUMN gpu VARCHAR(100)`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN status VARCHAR(20) DEFAULT 'Active'`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN avatarUrl VARCHAR(512) DEFAULT NULL`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE chat_groups ADD COLUMN avatarUrl VARCHAR(512) DEFAULT NULL`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN lastSeen DATETIME DEFAULT NULL`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN tl_id VARCHAR(255) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees MODIFY tl_id VARCHAR(255) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN documents LONGTEXT DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN resume_url VARCHAR(512) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN id_proof_url VARCHAR(512) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN joining_date VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN leaving_date VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS employee_team_leaders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id VARCHAR(100) NOT NULL,
        tl_id VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_emp_tl (employee_id, tl_id),
        INDEX idx_emp (employee_id),
        INDEX idx_tl (tl_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE service_requests ADD COLUMN assigned_tl_id VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE service_requests ADD COLUMN attachment TEXT DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN assigned_tl_id VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE attendance_records ADD COLUMN punchInLatitude DECIMAL(10, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_records ADD COLUMN punchInLongitude DECIMAL(11, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_records ADD COLUMN punchOutLatitude DECIMAL(10, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_records ADD COLUMN punchOutLongitude DECIMAL(11, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_records ADD COLUMN punchSource VARCHAR(30) DEFAULT 'WEB'`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE employees ADD COLUMN biometric_id VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_records CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE attendance_breaks CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE chat_messages ADD COLUMN isEdited INT DEFAULT 0`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE chat_messages ADD COLUMN editedAt VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS agent_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employeeId VARCHAR(100) NOT NULL,
        employeeName VARCHAR(150) NOT NULL,
        action VARCHAR(100) NOT NULL,
        details TEXT,
        createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE agent_logs ADD COLUMN createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE chat_messages ADD COLUMN deletedForEveryone INT DEFAULT 0`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE chat_messages ADD COLUMN deletedForUsers TEXT DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE tasks ADD COLUMN fileUrl VARCHAR(512) DEFAULT NULL`);
  } catch (err) {
    // Column already exists, ignore error
  }

  try {
    await db.execute(`ALTER TABLE tasks ADD COLUMN project_id VARCHAR(50) DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE tasks ADD COLUMN completion_note TEXT DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.query(`
      UPDATE tasks t 
      INNER JOIN service_requests sr ON (t.project_id COLLATE utf8mb4_unicode_ci = sr.id COLLATE utf8mb4_unicode_ci)
      SET t.fileUrl = sr.attachment 
      WHERE (t.fileUrl IS NULL OR t.fileUrl = '') AND sr.attachment IS NOT NULL
    `);
  } catch(e) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS departments (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(100) NOT NULL UNIQUE
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sent_emails (
      id VARCHAR(100) PRIMARY KEY,
      to_address VARCHAR(150),
      subject VARCHAR(255),
      body TEXT,
      timestamp VARCHAR(50)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS tasks (
      id VARCHAR(50) PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      description TEXT,
      assignedTo VARCHAR(50),
      assignedToName VARCHAR(100),
      assignedBy VARCHAR(50),
      assignedByName VARCHAR(100),
      status VARCHAR(50) DEFAULT 'Pending',
      createdAt VARCHAR(50),
      startedAt VARCHAR(50),
      completedAt VARCHAR(50),
      totalDuration INT DEFAULT 0,
      fileUrl VARCHAR(512) DEFAULT NULL,
      project_id VARCHAR(50) DEFAULT NULL,
      completion_note TEXT DEFAULT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS db_meta (
      meta_key VARCHAR(50) PRIMARY KEY,
      meta_value VARCHAR(100)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS service_requests (
      id VARCHAR(100) PRIMARY KEY,
      clientId VARCHAR(50) NOT NULL,
      service_type VARCHAR(100) NOT NULL,
      requirements TEXT,
      attachment TEXT DEFAULT NULL,
      status VARCHAR(50) DEFAULT 'Pending',
      created_at VARCHAR(50) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS user_devices (
      id VARCHAR(100) PRIMARY KEY,
      userId VARCHAR(50) NOT NULL,
      fcmToken VARCHAR(255) NOT NULL UNIQUE,
      deviceId VARCHAR(100) NOT NULL UNIQUE,
      deviceModel VARCHAR(100),
      lastActive VARCHAR(50)
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id VARCHAR(100) PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      token VARCHAR(255) NOT NULL UNIQUE,
      createdAt VARCHAR(50) NOT NULL,
      expiresAt VARCHAR(50) NOT NULL,
      used INT DEFAULT 0
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS login_otps (
      id VARCHAR(100) PRIMARY KEY,
      employeeId VARCHAR(50) NOT NULL,
      email VARCHAR(255) NOT NULL,
      otp VARCHAR(255) NOT NULL,
      createdAt VARCHAR(50) NOT NULL,
      expiresAt VARCHAR(50) NOT NULL,
      used INT DEFAULT 0,
      INDEX idx_login_otp_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS security_audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id VARCHAR(100) NULL,
      identifier VARCHAR(150) NULL,
      user_name VARCHAR(150) NULL,
      user_role VARCHAR(50) NULL,
      target_user_id VARCHAR(100) NULL,
      target_user_name VARCHAR(150) NULL,
      browser_profile_id VARCHAR(150) NULL,
      google_email VARCHAR(150) NULL,
      google_name VARCHAR(150) NULL,
      google_sub VARCHAR(100) NULL,
      browser_profile_data TEXT NULL,
      action VARCHAR(100) NOT NULL,
      category VARCHAR(50) NOT NULL DEFAULT 'SECURITY',
      status VARCHAR(50) NOT NULL DEFAULT 'INFO',
      ip_address VARCHAR(100) NULL,
      country VARCHAR(50) NULL,
      browser VARCHAR(100) NULL,
      os VARCHAR(100) NULL,
      device VARCHAR(100) NULL,
      user_agent TEXT NULL,
      path VARCHAR(255) NULL,
      method VARCHAR(10) NULL,
      details TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_action (action),
      INDEX idx_category (category),
      INDEX idx_status (status),
      INDEX idx_ip (ip_address),
      INDEX idx_user_id (user_id),
      INDEX idx_target_user_id (target_user_id),
      INDEX idx_browser_profile_id (browser_profile_id),
      INDEX idx_google_email (google_email),
      INDEX idx_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN target_user_id VARCHAR(100) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN target_user_name VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN browser_profile_id VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN google_email VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN google_name VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN google_sub VARCHAR(100) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD COLUMN browser_profile_data TEXT NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD INDEX idx_target_user_id (target_user_id)`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD INDEX idx_browser_profile_id (browser_profile_id)`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE security_audit_logs ADD INDEX idx_google_email (google_email)`);
  } catch (e) {}

  try {
    await db.query(`ALTER TABLE employees ADD COLUMN google_email VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE employees ADD COLUMN google_sub VARCHAR(100) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE employees ADD COLUMN chrome_profile_id VARCHAR(150) NULL`);
  } catch (e) {}
  try {
    await db.query(`ALTER TABLE employees ADD COLUMN last_browser_profile TEXT NULL`);
  } catch (e) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id VARCHAR(100) PRIMARY KEY,
      senderId VARCHAR(50) NOT NULL,
      senderName VARCHAR(100) NOT NULL,
      receiverId VARCHAR(50) NOT NULL,
      messageType VARCHAR(20) DEFAULT 'text',
      content TEXT,
      fileUrl TEXT DEFAULT NULL,
      fileName VARCHAR(255) DEFAULT NULL,
      fileSize VARCHAR(50) DEFAULT NULL,
      replyToMessageId VARCHAR(100) DEFAULT NULL,
      isRead TINYINT(1) DEFAULT 0,
      timestamp VARCHAR(50) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try {
    await db.execute('ALTER TABLE chat_messages ADD COLUMN replyToMessageId VARCHAR(100) DEFAULT NULL');
  } catch (err) {
    // Column might already exist
  }

  try {
    await db.execute('ALTER TABLE chat_messages ADD COLUMN isRead TINYINT(1) DEFAULT 0');
  } catch (err) {
    // Column might already exist
  }

  // Create indexes if they don't exist
  try {
    await db.execute(`CREATE INDEX idx_chat_sender ON chat_messages(senderId)`);
  } catch (err) {}
  try {
    await db.execute(`CREATE INDEX idx_chat_receiver ON chat_messages(receiverId)`);
  } catch (err) {}
  try {
    await db.execute(`CREATE INDEX idx_chat_timestamp ON chat_messages(timestamp)`);
  } catch (err) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_groups (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      createdBy VARCHAR(50) NOT NULL,
      createdAt VARCHAR(50) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_group_members (
      groupId VARCHAR(100) NOT NULL,
      employeeId VARCHAR(50) NOT NULL,
      PRIMARY KEY (groupId, employeeId),
      FOREIGN KEY (groupId) REFERENCES chat_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS attendance_records (
      id VARCHAR(100) PRIMARY KEY,
      employeeId VARCHAR(50) NOT NULL,
      employeeName VARCHAR(100) NOT NULL,
      date VARCHAR(20) NOT NULL,
      punchInTime VARCHAR(50) NOT NULL,
      punchOutTime VARCHAR(50) DEFAULT NULL,
      status VARCHAR(50) DEFAULT 'Present',
      totalWorkMinutes INT DEFAULT 0,
      totalBreakMinutes INT DEFAULT 0,
      netWorkMinutes INT DEFAULT 0,
      ipAddress VARCHAR(45) DEFAULT NULL,
      deviceInfo VARCHAR(255) DEFAULT NULL,
      remarks TEXT DEFAULT NULL,
      breakStatus VARCHAR(20) DEFAULT 'None',
      modifiedBy VARCHAR(100) DEFAULT NULL,
      modifiedReason TEXT DEFAULT NULL,
      UNIQUE KEY uk_emp_date (employeeId, date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS attendance_breaks (
      id VARCHAR(100) PRIMARY KEY,
      attendanceId VARCHAR(100) NOT NULL,
      employeeId VARCHAR(50) NOT NULL,
      breakType VARCHAR(50) DEFAULT 'Tea Break',
      startTime VARCHAR(50) NOT NULL,
      endTime VARCHAR(50) DEFAULT NULL,
      durationMinutes INT DEFAULT 0,
      INDEX idx_att_id (attendanceId),
      INDEX idx_emp_id (employeeId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS leave_requests (
      id VARCHAR(100) PRIMARY KEY,
      employeeId VARCHAR(50) NOT NULL,
      employeeName VARCHAR(100) NOT NULL,
      leaveType VARCHAR(50) NOT NULL,
      fromDate VARCHAR(20) NOT NULL,
      toDate VARCHAR(20) NOT NULL,
      totalDays INT DEFAULT 1,
      reason TEXT,
      status VARCHAR(20) DEFAULT 'Pending',
      appliedAt VARCHAR(50) NOT NULL,
      reviewedBy VARCHAR(100) DEFAULT NULL,
      reviewedAt VARCHAR(50) DEFAULT NULL,
      rejectionReason TEXT DEFAULT NULL,
      INDEX idx_leave_emp (employeeId),
      INDEX idx_leave_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS blocked_users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      blockerId VARCHAR(50) NOT NULL,
      blockedId VARCHAR(50) NOT NULL,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_blocker_blocked (blockerId, blockedId),
      INDEX idx_blocker (blockerId),
      INDEX idx_blocked (blockedId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS support_enquiries (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(150) NOT NULL,
      category VARCHAR(50) DEFAULT 'General',
      subject VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      status VARCHAR(20) DEFAULT 'Pending',
      created_at VARCHAR(50) NOT NULL,
      ipAddress VARCHAR(45) DEFAULT NULL,
      INDEX idx_support_email (email),
      INDEX idx_support_status (status),
      INDEX idx_support_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS projects (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      client_id VARCHAR(50) NOT NULL,
      description TEXT,
      status VARCHAR(50) DEFAULT 'planning',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS project_departments (
      project_id VARCHAR(100) NOT NULL,
      department_id VARCHAR(50) NOT NULL,
      PRIMARY KEY (project_id, department_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS campaigns (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      start_date VARCHAR(50),
      end_date VARCHAR(50),
      budget DECIMAL(12, 2) DEFAULT 0,
      status VARCHAR(50) DEFAULT 'Active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS leads (
      id VARCHAR(100) PRIMARY KEY,
      campaign_id VARCHAR(100),
      name VARCHAR(150),
      email VARCHAR(150),
      phone VARCHAR(50),
      status VARCHAR(50) DEFAULT 'New',
      notes TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS marketing_locations (
      id VARCHAR(100) PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      latitude DECIMAL(10, 8) NOT NULL,
      longitude DECIMAL(11, 8) NOT NULL,
      address TEXT,
      timestamp VARCHAR(50) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS marketing_attendance (
      id VARCHAR(50) PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      from_location VARCHAR(255) DEFAULT NULL,
      to_location VARCHAR(255) DEFAULT NULL,
      notes TEXT DEFAULT NULL,
      check_in_at TIMESTAMP NULL,
      check_in_latitude DECIMAL(10, 8),
      check_in_longitude DECIMAL(11, 8),
      check_out_at TIMESTAMP NULL,
      check_out_latitude DECIMAL(10, 8),
      check_out_longitude DECIMAL(11, 8),
      total_km DECIMAL(10, 2) DEFAULT 0,
      status VARCHAR(50),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN from_location VARCHAR(255) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN to_location VARCHAR(255) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN notes TEXT DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_in_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_in_latitude DECIMAL(10, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_in_longitude DECIMAL(11, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_out_at TIMESTAMP NULL DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_out_latitude DECIMAL(10, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN check_out_longitude DECIMAL(11, 8) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN total_km DECIMAL(10, 2) DEFAULT 0`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN status VARCHAR(50) DEFAULT 'Checked In'`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE marketing_attendance ADD COLUMN device_id VARCHAR(100) DEFAULT NULL`);
  } catch (err) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS marketing_location_logs (
      id VARCHAR(100) PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      attendance_id VARCHAR(100) NOT NULL,
      latitude DECIMAL(10, 8) NOT NULL,
      longitude DECIMAL(11, 8) NOT NULL,
      accuracy DECIMAL(10, 2),
      recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try { await db.execute(`ALTER TABLE marketing_location_logs ADD COLUMN recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS marketing_visits (
      id VARCHAR(100) PRIMARY KEY,
      marketing_employee_id VARCHAR(50) NOT NULL,
      client_id VARCHAR(50),
      project_id VARCHAR(50),
      location VARCHAR(255),
      latitude DECIMAL(10, 8),
      longitude DECIMAL(11, 8),
      check_in_at TIMESTAMP NULL,
      check_out_at TIMESTAMP NULL,
      notes TEXT,
      status VARCHAR(50)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS marketing_authorizations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL UNIQUE,
      employee_name VARCHAR(150),
      assigned_by VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try {
    await db.execute(`ALTER TABLE work_submissions ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE work_submissions ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE work_submission_history ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}

  try { await db.execute(`ALTER TABLE projects ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE projects ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}

  try { await db.execute(`ALTER TABLE packages ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE packages ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}

  try { await db.execute(`ALTER TABLE campaigns ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE leads ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  
  try { await db.execute(`ALTER TABLE client_seo_reports ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN banner_url TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN caption TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN hashtags TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN platforms VARCHAR(255) DEFAULT '["facebook", "instagram"]'`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN scheduled_at DATETIME DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN published_at DATETIME DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN social_post_ids TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN designer_id VARCHAR(50) DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN designer_name VARCHAR(100) DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_smo_requests ADD COLUMN revision_notes TEXT DEFAULT NULL`); } catch (err) {}
  
  try { await db.execute(`ALTER TABLE client_paid_ads ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_paid_ads ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}
  
  try { await db.execute(`ALTER TABLE client_details MODIFY COLUMN client_id VARCHAR(50) COLLATE utf8mb4_unicode_ci`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN fb_page_id VARCHAR(100) DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN ig_business_id VARCHAR(100) DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN meta_access_token TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN crm_company_id INT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_details ADD COLUMN crm_api_key VARCHAR(100) DEFAULT NULL`); } catch (err) {}
  
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}
  
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN attachment TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN tl_attachment TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN replied_by_name VARCHAR(150) DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN client_reply TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN client_reply_attachment TEXT DEFAULT NULL`); } catch (err) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN client_replied_at TIMESTAMP NULL DEFAULT NULL`); } catch (err) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS work_submissions (
      id VARCHAR(100) PRIMARY KEY,
      task_id VARCHAR(50) NOT NULL,
      project_id VARCHAR(100) NOT NULL,
      submitted_by VARCHAR(50) NOT NULL,
      status VARCHAR(50) DEFAULT 'Draft',
      description TEXT,
      file_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS work_submission_history (
      id VARCHAR(100) PRIMARY KEY,
      submission_id VARCHAR(100) NOT NULL,
      changed_by VARCHAR(50) NOT NULL,
      old_status VARCHAR(50),
      new_status VARCHAR(50),
      comment TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_seo_reports (
      id VARCHAR(100) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      month VARCHAR(20) NOT NULL,
      year VARCHAR(10) NOT NULL,
      file_url TEXT NOT NULL,
      status VARCHAR(50) DEFAULT 'Uploaded',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_smo_requests (
      id VARCHAR(100) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      requirements TEXT NOT NULL,
      status VARCHAR(50) DEFAULT 'Pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_paid_ads (
      id VARCHAR(100) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      platform VARCHAR(100) NOT NULL,
      total_budget DECIMAL(12, 2) DEFAULT 0,
      spent_amount DECIMAL(12, 2) DEFAULT 0,
      pending_balance DECIMAL(12, 2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_client_platform (client_id, platform)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_details (
      client_id VARCHAR(50) PRIMARY KEY,
      company_name VARCHAR(255),
      phone VARCHAR(50),
      whatsapp VARCHAR(50),
      address TEXT,
      gst_number VARCHAR(100),
      website_url VARCHAR(255),
      primary_service VARCHAR(100),
      notes TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (client_id) REFERENCES employees(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS packages (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      price DECIMAL(10, 2) NOT NULL,
      billing_cycle VARCHAR(50) DEFAULT 'Monthly',
      features TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_package_overrides (
      id VARCHAR(50) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      package_id VARCHAR(50) NOT NULL,
      custom_price DECIMAL(10, 2) NOT NULL,
      status VARCHAR(50) DEFAULT 'Active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_client_package (client_id, package_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  // Migrate client_package_overrides: add columns added after initial schema
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN custom_name VARCHAR(255) DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN custom_description TEXT DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN custom_billing_cycle VARCHAR(100) DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE client_package_overrides ADD COLUMN custom_features TEXT DEFAULT NULL`); } catch (e) {}

  
  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_notes (
      id VARCHAR(100) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      note TEXT NOT NULL,
      tl_reply TEXT DEFAULT NULL,
      status VARCHAR(50) DEFAULT 'Unread',
      attachment TEXT DEFAULT NULL,
      tl_attachment TEXT DEFAULT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      sender_role VARCHAR(50) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN created_by VARCHAR(100) DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE client_notes ADD COLUMN sender_role VARCHAR(50) DEFAULT NULL`); } catch (e) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS invoices (
      id VARCHAR(100) PRIMARY KEY,
      client_id VARCHAR(50) NOT NULL,
      package_id VARCHAR(50) NOT NULL,
      amount DECIMAL(10, 2) NOT NULL,
      status VARCHAR(50) DEFAULT 'Pending',
      transaction_id VARCHAR(100),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS candidates_pool (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(150),
      phone VARCHAR(50),
      role_applied VARCHAR(100),
      status VARCHAR(50) DEFAULT 'Pending',
      feedback TEXT,
      resume_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try {
    await db.execute(`ALTER TABLE domains ADD COLUMN card_details VARCHAR(255) DEFAULT NULL`);
  } catch (err) {}

  try {
    await db.execute(`ALTER TABLE invoices ADD COLUMN transaction_id VARCHAR(100) DEFAULT NULL`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE invoices ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  } catch (err) {}
  try {
    await db.execute(`ALTER TABLE invoices ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`);
  } catch (err) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS domains (
      id VARCHAR(100) PRIMARY KEY,
      domain_name VARCHAR(255) NOT NULL UNIQUE,
      client_id VARCHAR(50) DEFAULT NULL,
      client_name VARCHAR(150) DEFAULT NULL,
      client_email VARCHAR(150) DEFAULT NULL,
      registrar VARCHAR(100) DEFAULT 'GoDaddy',
      registration_date VARCHAR(50) DEFAULT NULL,
      expiry_date VARCHAR(50) NOT NULL,
      auto_renew INT DEFAULT 0,
      renewal_cost DECIMAL(10, 2) DEFAULT 0,
      card_details VARCHAR(255) DEFAULT NULL,
      status VARCHAR(50) DEFAULT 'Active',
      last_notified_at VARCHAR(50) DEFAULT NULL,
      notes TEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_domain_name (domain_name),
      INDEX idx_expiry_date (expiry_date),
      INDEX idx_domain_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS candidate_registrations (
      id VARCHAR(100) PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(150) NOT NULL,
      phone VARCHAR(50),
      address TEXT,
      experience_level VARCHAR(50),
      experience_details TEXT,
      status VARCHAR(50) DEFAULT 'Pending',
      resume_url TEXT,
      portfolio_url TEXT,
      education TEXT,
      skills TEXT,
      notice_period VARCHAR(50),
      position_applied VARCHAR(150),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS candidate_tests (
      id VARCHAR(100) PRIMARY KEY,
      candidate_employee_id VARCHAR(100) NOT NULL,
      test_title VARCHAR(255) NOT NULL,
      test_instructions TEXT,
      file_url TEXT,
      test_type VARCHAR(50) DEFAULT 'text',
      test_data JSON,
      status VARCHAR(50) DEFAULT 'Pending',
      score INT DEFAULT NULL,
      submitted_at TIMESTAMP NULL DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN address TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN experience_level VARCHAR(50)`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN experience_details TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN status VARCHAR(50) DEFAULT 'Pending'`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN resume_url TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN portfolio_url TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN education TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN skills TEXT`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN notice_period VARCHAR(50)`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_registrations ADD COLUMN position_applied VARCHAR(150)`); } catch (e) {}

  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN test_type VARCHAR(50) DEFAULT 'text'`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN test_data JSON DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN score INT DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN submitted_at TIMESTAMP NULL DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN file_url TEXT DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN test_instructions TEXT DEFAULT NULL`); } catch (e) {}
  try { await db.execute(`ALTER TABLE candidate_tests ADD COLUMN status VARCHAR(50) DEFAULT 'Pending'`); } catch (e) {}

  
  await db.execute(`
    CREATE TABLE IF NOT EXISTS eod_reports (
      id VARCHAR(100) PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      report_text TEXT NOT NULL,
      status VARCHAR(50) DEFAULT 'Pending',
      submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  try { await db.execute(`ALTER TABLE eod_reports ADD COLUMN submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`); } catch (e) {}
  try { await db.execute(`ALTER TABLE eod_reports ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`); } catch (e) {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS notifications (
      id VARCHAR(100) PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      is_read INT DEFAULT 0,
      link VARCHAR(512) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_notif_user (user_id),
      INDEX idx_notif_read (is_read)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id VARCHAR(100) PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      endpoint TEXT NOT NULL,
      keys_p256dh TEXT NOT NULL,
      keys_auth TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_push_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  // Ensure standard test/operational accounts (emp_tl, admin) exist and are Active
  try {
    const pepper = process.env.PASSWORD_PEPPER || 'devicedesk_secure_pepper_key_2026';
    const defaultPassHash = await bcrypt.hash('password123' + pepper, 10);
    await db.execute(`
      INSERT INTO employees (id, name, email, password, role, department, ticketLimit, status)
      VALUES 
        ('admin', 'Administrator', 'admin@devicedesk.com', ?, 'Admin', 'Management', 20, 'Active')
      ON DUPLICATE KEY UPDATE status='Active'
    `, [defaultPassHash, defaultPassHash]);
  } catch (err) {}

  // Check if DB was already seeded
  const [metaRows] = await db.execute("SELECT meta_value FROM db_meta WHERE meta_key = 'seeded' LIMIT 1");
  const alreadySeeded = metaRows.length > 0 && metaRows[0].meta_value === 'true';

  if (!alreadySeeded) {
    // Seed departments if empty
    const [deptRows] = await db.execute('SELECT COUNT(*) as count FROM departments');
    if (deptRows[0].count === 0) {
      for (const d of initialDepartments) {
        await db.execute(
          `INSERT IGNORE INTO departments (id, name) VALUES (?, ?)`,
          [n(d.id), n(d.name)]
        );
      }
    }

    // Seed employees if empty
    const [empRows] = await db.execute('SELECT COUNT(*) as count FROM employees');
    if (empRows[0].count === 0) {
      const pepper = process.env.PASSWORD_PEPPER || 'devicedesk_secure_pepper_key_2026';
      for (const e of initialEmployees) {
        const firstName = e.name ? e.name.split(' ')[0].toLowerCase() : 'employee';
        const email = e.email || `${firstName}@yopmail.com`;
        const rawPassword = e.password || `${firstName}123`;
        let hashedPassword = rawPassword;
        if (!rawPassword.startsWith('$2a$') && !rawPassword.startsWith('$2b$')) {
          hashedPassword = await bcrypt.hash(rawPassword + pepper, 10);
        }
        const ticketLimit = e.ticketLimit !== undefined ? e.ticketLimit : 5;
        await db.execute(
          `INSERT IGNORE INTO employees (id, name, email, password, role, department, ticketLimit) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [n(e.id), n(e.name), n(email), hashedPassword, n(e.role), n(e.department), ticketLimit]
        );
      }
    }

    // Seed systems if empty
    const [sysRows] = await db.execute('SELECT COUNT(*) as count FROM systems');
    if (sysRows[0].count === 0) {
      for (const s of initialSystems) {
        await db.execute(
          `INSERT IGNORE INTO systems (id, systemNumber, cpu, ram, storage, os, model, assignedTo, status, remarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [n(s.id), n(s.systemNumber), n(s.cpu), n(s.ram), n(s.storage), n(s.os), n(s.model), n(s.assignedTo), n(s.status), n(s.remarks)]
        );
      }
    }

    // Seed tickets if empty
    const [tktRows] = await db.execute('SELECT COUNT(*) as count FROM tickets');
    if (tktRows[0].count === 0) {
      for (const t of initialTickets) {
        await db.execute(
          `INSERT IGNORE INTO tickets (id, title, description, category, severity, status, systemId, systemNumber, raisedBy, raisedByName, createdAt, startedAt, resolvedAt, resolutionRemarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [n(t.id), n(t.title), n(t.description), n(t.category), n(t.severity), n(t.status), n(t.systemId), n(t.systemNumber), n(t.raisedBy), n(t.raisedByName), n(t.createdAt), n(t.startedAt), n(t.resolvedAt), n(t.resolutionRemarks)]
        );
      }
    }

    // Seed assignment history if empty
    const [histRows] = await db.execute('SELECT COUNT(*) as count FROM assignment_history');
    if (histRows[0].count === 0) {
      const initialHistory = initialSystems
        .filter(s => s.assignedTo)
        .map((s, idx) => ({
          id: 'log_seed_' + idx,
          employeeId: s.assignedTo,
          systemId: s.id,
          systemNumber: s.systemNumber,
          action: 'Assigned (Initial Seed)',
          timestamp: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
          assignedBy: 'System'
        }));
      for (const h of initialHistory) {
        await db.execute(
          `INSERT IGNORE INTO assignment_history (id, employeeId, systemId, systemNumber, action, timestamp, assignedBy) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [n(h.id), n(h.employeeId), n(h.systemId), n(h.systemNumber), n(h.action), n(h.timestamp), n(h.assignedBy)]
        );
      }
    }

    // Mark as seeded so it never auto-seeds again
    await db.execute("INSERT INTO db_meta (meta_key, meta_value) VALUES ('seeded', 'true') ON DUPLICATE KEY UPDATE meta_value='true'");
  }

  try {
    await db.execute(
      "INSERT INTO db_meta (meta_key, meta_value) VALUES ('schema_version', ?) ON DUPLICATE KEY UPDATE meta_value=VALUES(meta_value)",
      [DB_SCHEMA_VERSION]
    );
  } catch (e) {}
}

async function initWithRetry(maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const db = getPool();
    try {
      await initializeDatabase(db);
      global.__dbInitDone = true;
      return db;
    } catch (err) {
      lastErr = err;
      if (isTransientNetworkError(err) && attempt < maxAttempts) {
        console.warn(`[DB Init] Transient socket error (${err.code || err.message}), retrying (${attempt}/${maxAttempts})...`);
        try {
          await global.mysqlPool?.end?.();
        } catch (e) {}
        global.mysqlPool = null;
        await new Promise((r) => setTimeout(r, attempt * 500));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function getDbConnection() {
  if (global.__dbInitDone && global.mysqlPool) {
    return global.mysqlPool;
  }
  if (!global.__dbInitPromise) {
    global.__dbInitPromise = initWithRetry().catch(err => {
      console.error('Database initialization failed:', err);
      global.__dbInitPromise = null;
      throw err;
    });
  }
  return await global.__dbInitPromise;
}

