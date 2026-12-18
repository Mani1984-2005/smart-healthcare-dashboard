import pool from '../config/db.js';

export async function insertPrescription(
  {
    userId,
    originalFilename,
    storedFilename,
    filePath,
    fileSizeBytes,
    mimeType,
    uploadSource,
    checksum,
    hospitalId,
  },
  client = pool
) {
  const { rows } = await client.query(
    `INSERT INTO prescriptions
      (user_id, original_filename, stored_filename, file_path, file_size_bytes,
       mime_type, upload_source, checksum_sha256, status, hospital_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'uploaded', $9)
     RETURNING *`,
    [
      userId,
      originalFilename,
      storedFilename,
      filePath,
      fileSizeBytes,
      mimeType,
      uploadSource,
      checksum,
      hospitalId,
    ]
  );
  return rows[0];
}

export async function updatePrescriptionStatus(id, status, client = pool) {
  await client.query(`UPDATE prescriptions SET status = $2 WHERE id = $1`, [id, status]);
}

export async function markOcrRunningForImage(
  id,
  { preprocessedPath, width, height },
  client = pool
) {
  await client.query(
    `UPDATE prescriptions SET
       status = 'ocr_running',
       preprocessed_path = $2,
       image_width = $3,
       image_height = $4
     WHERE id = $1`,
    [id, preprocessedPath, width, height]
  );
}

export async function markOcrComplete(
  id,
  { text, confidence, durationMs, language, engine },
  client = pool
) {
  const { rows } = await client.query(
    `UPDATE prescriptions SET
       status = 'ocr_complete',
       raw_ocr_text = $2,
       ocr_confidence = $3,
       ocr_duration_ms = $4,
       ocr_language = $5,
       ocr_engine = $6
     WHERE id = $1
     RETURNING *`,
    [id, text, confidence, durationMs, language, engine]
  );
  return rows[0];
}

export async function markOcrFailed(id, errorMessage, client = pool) {
  const { rows } = await client.query(
    `UPDATE prescriptions SET
       status = 'ocr_failed',
       ocr_engine = NULL,
       error_message = $2
     WHERE id = $1
     RETURNING *`,
    [id, errorMessage]
  );
  return rows[0];
}

export async function listPrescriptions(
  { patientId = null, hospitalId = null, platformAdmin = false, strictMode = false, limit, offset },
  client = pool
) {
  const conditions = [];
  const params = [];
  if (patientId) {
    params.push(patientId);
    conditions.push(`patient_id = $${params.length}`);
  }
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `hospital_id = $${params.length}`
        : `(hospital_id = $${params.length} OR hospital_id IS NULL)`
    );
  }
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows, count] = await Promise.all([
    client.query(
      `SELECT * FROM prescriptions
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    client.query(
      `SELECT COUNT(*)::int AS total FROM prescriptions ${whereSql}`,
      params
    ),
  ]);
  return { rows: rows.rows, total: count.rows[0].total };
}

export async function exportPrescriptions(
  { patientId = null, hospitalId = null, platformAdmin = false, strictMode = false, maxRecords },
  client = pool
) {
  const conditions = [];
  const params = [];
  if (patientId) {
    params.push(patientId);
    conditions.push(`patient_id = $${params.length}`);
  }
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `hospital_id = $${params.length}`
        : `(hospital_id = $${params.length} OR hospital_id IS NULL)`
    );
  }
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await client.query(
    `SELECT * FROM prescriptions
     ${whereSql}
     ORDER BY created_at DESC
     LIMIT $${params.length + 1}`,
    [...params, maxRecords]
  );
  return rows;
}

export async function findPrescriptionById(id, client = pool) {
  const { rows } = await client.query(`SELECT * FROM prescriptions WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function findPrescriptionAuthorizationMeta(id, client = pool) {
  const { rows } = await client.query(
    `SELECT id, patient_id, hospital_id FROM prescriptions WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

export async function deletePrescriptionById(id, client = pool) {
  await client.query(`DELETE FROM prescriptions WHERE id = $1`, [id]);
}

export async function listAuditTrail(prescriptionId, client = pool) {
  const { rows } = await client.query(
    `SELECT id, action, details, ip_address, user_agent, created_at
     FROM audit_logs
     WHERE prescription_id = $1
     ORDER BY created_at ASC`,
    [prescriptionId]
  );
  return rows;
}
