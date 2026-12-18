import pool from '../config/db.js';

const UPDATABLE_COLUMNS = {
  status: 'status',
  raw_ocr_text: 'raw_ocr_text',
  ocr_confidence: 'ocr_confidence',
  ocr_duration_ms: 'ocr_duration_ms',
  ocr_language: 'ocr_language',
  ocr_engine: 'ocr_engine',
  error_message: 'error_message',
  preprocessed_path: 'preprocessed_path',
  image_width: 'image_width',
  image_height: 'image_height',
};

export async function acquireChecksumAdvisoryLock(client, checksumSha256) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `prescription_upload:${checksumSha256}`,
  ]);
}

export async function findActiveUploadByChecksum(runner, checksumSha256) {
  const result = await runner.query(
    `SELECT * FROM prescription_uploads
     WHERE checksum_sha256 = $1 AND deleted_at IS NULL
     ORDER BY created_at ASC
     LIMIT 1`,
    [checksumSha256]
  );
  return result.rows[0] || null;
}

export async function insertUploadRow(client, fields) {
  const result = await client.query(
    `INSERT INTO prescription_uploads
       (original_filename, stored_filename, file_path, file_size_bytes,
        mime_type, upload_source, checksum_sha256,
        image_width, image_height, patient_id, doctor_id, hospital_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'uploaded')
     RETURNING *`,
    [
      fields.originalFilename,
      fields.storedFilename,
      fields.filePath,
      fields.fileSizeBytes,
      fields.mimeType,
      fields.uploadSource,
      fields.checksumSha256,
      fields.imageWidth ?? null,
      fields.imageHeight ?? null,
      fields.patientId ?? null,
      fields.doctorId ?? null,
      fields.hospitalId ?? null,
    ]
  );
  return result.rows[0];
}

export async function updateUploadRow(runner, id, fields) {
  const entries = Object.entries(fields).filter(([key]) => key in UPDATABLE_COLUMNS);
  if (entries.length === 0) {
    throw new Error('updateUpload called with no updatable fields');
  }
  const sets = entries.map(([key], i) => `${UPDATABLE_COLUMNS[key]} = $${i + 2}`);
  const values = [id, ...entries.map(([, value]) => value)];
  const result = await runner.query(
    `UPDATE prescription_uploads SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    values
  );
  return result.rows[0] || null;
}

export async function findUploadById(runner, id, { includeDeleted = false } = {}) {
  const result = await runner.query(
    `SELECT * FROM prescription_uploads
     WHERE id = $1${includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
    [id]
  );
  return result.rows[0] || null;
}

export async function listAuditEntriesForUpload(runner, uploadId) {
  const result = await runner.query(
    `SELECT id, upload_id, action, details, actor_label, ip_address, user_agent, created_at
     FROM prescription_upload_audit
     WHERE upload_id = $1
     ORDER BY created_at ASC, id ASC`,
    [uploadId]
  );
  return result.rows;
}

export async function listUploadRecords(
  runner,
  {
    limit,
    offset,
    status = null,
    uploadSource = null,
    filenameQuery = null,
    includeDeleted = false,
    hospitalId = null,
    isPlatformAdmin = false,
    strictTenantIsolation = false,
  }
) {
  const where = [];
  const values = [];
  const push = (clause, value) => {
    values.push(value);
    where.push(clause.replace('?', `$${values.length}`));
  };
  if (!includeDeleted) where.push('deleted_at IS NULL');
  if (status) push('status = ?', status);
  if (uploadSource) push('upload_source = ?', uploadSource);
  if (filenameQuery) {
    const escaped = filenameQuery.replace(/[\\%_]/g, (m) => `\\${m}`);
    push('original_filename ILIKE ?', `%${escaped}%`);
  }
  if (!isPlatformAdmin && hospitalId) {
    if (strictTenantIsolation) {
      push('hospital_id = ?', hospitalId);
    } else {
      values.push(hospitalId);
      where.push(`(hospital_id = $${values.length} OR hospital_id IS NULL)`);
    }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, count] = await Promise.all([
    runner.query(
      `SELECT * FROM prescription_uploads ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
    ),
    runner.query(
      `SELECT COUNT(*)::int AS total FROM prescription_uploads ${whereSql}`,
      values
    ),
  ]);
  return { rows: rows.rows, total: count.rows[0].total };
}

export async function findUploadForUpdate(client, id) {
  const existing = await client.query(
    `SELECT id, original_filename, deleted_at FROM prescription_uploads
     WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return existing.rows[0] || null;
}

export async function markUploadDeleted(client, id) {
  const updated = await client.query(
    `UPDATE prescription_uploads
     SET deleted_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  return updated.rows[0];
}

export async function insertAuditEntryRow(
  runner = pool,
  { uploadId, action, details = {}, actorLabel = null, ipAddress = null, userAgent = null }
) {
  await runner.query(
    `INSERT INTO prescription_upload_audit
       (upload_id, action, details, actor_label, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      uploadId,
      action,
      JSON.stringify(details ?? {}),
      actorLabel,
      ipAddress || null,
      userAgent ? String(userAgent).slice(0, 500) : null,
    ]
  );
}
