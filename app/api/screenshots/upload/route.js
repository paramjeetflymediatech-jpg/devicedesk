import { NextResponse } from 'next/server';
import { getDbConnection } from '../../db/db';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { uploadFile, deleteFile } from '../../utils/storageManager.js';

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}

async function ensureScreenshotSchema(pool) {
  if (global.__screenshotSchemaReady) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS screenshots (
        id VARCHAR(100) PRIMARY KEY,
        employeeId VARCHAR(50) NOT NULL,
        employeeName VARCHAR(100) NOT NULL,
        department VARCHAR(100),
        imageUrl TEXT NOT NULL,
        capturedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        shiftId VARCHAR(100),
        ipAddress VARCHAR(50),
        systemNumber VARCHAR(50),
        captureType VARCHAR(50) DEFAULT 'FULL_DESKTOP',
        activityScore INT DEFAULT 100,
        INDEX idx_emp (employeeId),
        INDEX idx_capturedAt (capturedAt)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // Ensure capturedAt column has default timestamp and missing columns exist
    try {
      await pool.query(`ALTER TABLE screenshots MODIFY capturedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL`);
    } catch (e) {}
    try {
      await pool.query(`ALTER TABLE screenshots ADD COLUMN captureType VARCHAR(50) DEFAULT 'FULL_DESKTOP'`);
    } catch (e) {}
    try {
      await pool.query(`ALTER TABLE screenshots ADD COLUMN activityScore INT DEFAULT 100`);
    } catch (e) {}
    try {
      await pool.query(`UPDATE screenshots SET capturedAt = NOW() WHERE capturedAt IS NULL`);
    } catch (e) {}

    await pool.query(`
      CREATE TABLE IF NOT EXISTS agent_registrations (
        id VARCHAR(100) PRIMARY KEY,
        employeeId VARCHAR(100) NOT NULL,
        employeeName VARCHAR(150) NOT NULL,
        department VARCHAR(100),
        systemNumber VARCHAR(100),
        ipAddress VARCHAR(50),
        osPlatform VARCHAR(50),
        serverUrl VARCHAR(255),
        status VARCHAR(50) DEFAULT 'ACTIVE',
        installedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        lastSeenAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_emp_sys (employeeId, systemNumber)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    global.__screenshotSchemaReady = true;
  } catch (e) {
    console.warn('Schema init notice:', e.message);
  }
}

export async function POST(req) {
  try {
    const pool = await getDbConnection();
    await ensureScreenshotSchema(pool);
    const contentType = req.headers.get('content-type') || '';
    let employeeId = '';
    let employeeName = '';
    let department = '';
    let shiftId = '';
    let ipAddress = '';
    let systemNumber = '';
    let activityScore = 100;
    let fileBuffer = null;
    let fileExtension = 'jpg';
    let captureType = 'FULL_DESKTOP';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') || formData.get('screenshot');
      employeeId = formData.get('employeeId') || 'EMP-UNKNOWN';
      employeeName = formData.get('employeeName') || 'Unknown Employee';
      department = formData.get('department') || 'General';
      shiftId = formData.get('shiftId') || null;
      ipAddress = formData.get('ipAddress') || req.headers.get('x-forwarded-for') || '127.0.0.1';
      systemNumber = formData.get('systemNumber') || 'N/A';
      captureType = formData.get('captureType') || 'FULL_DESKTOP';
      activityScore = parseInt(formData.get('activityScore') || '100', 10);

      if (file) {
        const bytes = await file.arrayBuffer();
        fileBuffer = Buffer.from(bytes);
        const nameParts = file.name ? file.name.split('.') : [];
        if (nameParts.length > 1) {
          fileExtension = nameParts.pop().toLowerCase();
        }
      }
    } else {
      const body = await req.json();
      employeeId = body.employeeId || 'EMP-UNKNOWN';
      employeeName = body.employeeName || 'Unknown Employee';
      department = body.department || 'General';
      shiftId = body.shiftId || null;
      ipAddress = body.ipAddress || req.headers.get('x-forwarded-for') || '127.0.0.1';
      systemNumber = body.systemNumber || 'N/A';
      captureType = body.captureType || 'FULL_DESKTOP';
      activityScore = body.activityScore !== undefined ? parseInt(body.activityScore, 10) : 100;

      if (body.base64Image) {
        const base64Data = body.base64Image.replace(/^data:image\/\w+;base64,/, '');
        fileBuffer = Buffer.from(base64Data, 'base64');
      }
    }

    // Resolve canonical employee ID & name from employees or agent_registrations
    try {
      const [empLookup] = await pool.query(
        `SELECT id, name, department FROM employees WHERE LOWER(id) = LOWER(?) OR LOWER(name) = LOWER(?) OR LOWER(email) = LOWER(?) LIMIT 1`,
        [employeeId, employeeName, employeeId]
      );
      if (empLookup && empLookup.length > 0) {
        employeeId = empLookup[0].id;
        employeeName = empLookup[0].name || employeeName;
        department = empLookup[0].department || department;
      } else {
        const [regLookup] = await pool.query(
          `SELECT employeeId, employeeName, department FROM agent_registrations WHERE LOWER(employeeId) = LOWER(?) OR LOWER(employeeName) = LOWER(?) LIMIT 1`,
          [employeeId, employeeName]
        );
        if (regLookup && regLookup.length > 0) {
          employeeId = regLookup[0].employeeId;
          employeeName = regLookup[0].employeeName || employeeName;
          department = regLookup[0].department || department;
        }
      }
    } catch (lookupErr) {}

    if (!fileBuffer || fileBuffer.length === 0) {
      return NextResponse.json({ success: false, error: 'No image data provided' }, { status: 400 });
    }

    const screenshotId = uuidv4();
    const fileName = `scr_${employeeId}_${Date.now()}_${screenshotId.slice(0, 8)}.${fileExtension}`;

    // Upload directly via storageManager:
    // When STORAGE_PROVIDER=sftp, fileBuffer is uploaded directly to WHM remote storage under devicedesk/screenshots/YYYY-MM/ without taking up VPS disk space.
    // If remote upload fails or provider is local, it safely falls back to local storage.
    let imageUrl = '';
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    try {
      imageUrl = await uploadFile(fileBuffer, fileName, 'devicedesk/screenshots');
    } catch (uploadErr) {
      console.error('Storage upload error, applying emergency local fallback:', uploadErr.message);
      const rootDir = process['cwd']();
      const subfolderPath = path.join('devicedesk', 'screenshots', currentMonth);
      const uploadDir = path.join(rootDir, 'public', 'uploads', subfolderPath);
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
      }
      const fallbackPath = path.join(uploadDir, fileName);
      await fs.promises.writeFile(fallbackPath, fileBuffer);
      imageUrl = `/uploads/devicedesk/screenshots/${currentMonth}/${fileName}`;
    }

    // If successfully uploaded to remote WHM storage, ensure any local screenshot copy is removed from VPS disk
    if (imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
      try {
        const rootDir = process['cwd']();
        const localCleanPaths = [
          path.join(rootDir, 'public', 'uploads', 'devicedesk', 'screenshots', currentMonth, fileName),
          path.join(rootDir, 'public', 'uploads', 'devicedesk', 'screenshots', fileName)
        ];
        for (const lp of localCleanPaths) {
          if (fs.existsSync(lp)) {
            await fs.promises.unlink(lp).catch(() => {});
          }
        }
      } catch (cleanupErr) {}
    }

    // 4. Save screenshot record with explicit timestamp
    await pool.query(
      `INSERT INTO screenshots (id, employeeId, employeeName, department, imageUrl, capturedAt, shiftId, ipAddress, systemNumber, captureType, activityScore)
       VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?)`,
      [screenshotId, employeeId, employeeName, department, imageUrl, shiftId, ipAddress, systemNumber, captureType, activityScore]
    );

    // Auto-register employee in employees table if not present
    try {
      if (employeeId && employeeId !== 'EMP-UNKNOWN') {
        const [empCheck] = await pool.query(`SELECT id FROM employees WHERE id = ?`, [employeeId]);
        if (!empCheck || empCheck.length === 0) {
          await pool.query(
            `INSERT INTO employees (id, name, department, status, role, createdAt) VALUES (?, ?, ?, 'ACTIVE', 'Employee', NOW())`,
            [employeeId, employeeName || employeeId, department || 'General']
          );
        }
      }
    } catch (empErr) {
      /* ignore if employees table has custom schema */
    }

    // Upsert into dedicated agent_registrations table
    try {
      await pool.query(`
        INSERT INTO agent_registrations (id, employeeId, employeeName, department, systemNumber, ipAddress, osPlatform, status, installedAt, lastSeenAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', NOW(), NOW())
        ON DUPLICATE KEY UPDATE 
          employeeName = VALUES(employeeName),
          department = VALUES(department),
          ipAddress = VALUES(ipAddress),
          lastSeenAt = NOW(),
          status = 'ACTIVE';
      `, [screenshotId, employeeId, employeeName, department, systemNumber, ipAddress, process.platform || 'windows']);
    } catch (regErr) {
      console.warn('agent_registrations upsert notice:', regErr.message);
    }

    // 6. Automated 180-Day Cleanup Maintenance (throttled to run at most once every 6 hours)
    const nowMs = Date.now();
    const sixHoursMs = 6 * 60 * 60 * 1000;
    if (!global.__lastScreenshotCleanupMs || (nowMs - global.__lastScreenshotCleanupMs) > sixHoursMs) {
      global.__lastScreenshotCleanupMs = nowMs;
      try {
        const [oldRows] = await pool.query(
          `SELECT imageUrl FROM screenshots WHERE capturedAt < NOW() - INTERVAL 180 DAY LIMIT 200`
        );
        if (oldRows && oldRows.length > 0) {
          for (const row of oldRows) {
            if (row.imageUrl) {
              try { await deleteFile(row.imageUrl); } catch (e) { /* ignore */ }
            }
          }
          await pool.query(
            `DELETE FROM screenshots WHERE capturedAt < NOW() - INTERVAL 180 DAY`
          );
        }
      } catch (cleanErr) {
        console.warn('180-day cleanup notice:', cleanErr.message);
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Screenshot uploaded successfully',
      data: {
        id: screenshotId,
        imageUrl,
        capturedAt: new Date().toISOString(),
        captureType
      }
    });

  } catch (err) {
    const isClientAbort =
      err?.code === 'ECONNRESET' ||
      err?.name === 'AbortError' ||
      /aborted/i.test(err?.message || '');
    if (isClientAbort) {
      console.warn('Upload screenshot aborted by client connection reset:', err?.message || err?.code);
      return new NextResponse(null, { status: 499 });
    }
    console.error('Upload screenshot error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
