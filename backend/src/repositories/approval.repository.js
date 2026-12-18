import pool from '../config/db.js';

export async function insertApprovalRequest(data, client = pool) {
  const { rows } = await client.query(
    `INSERT INTO approval_requests
       (entity_type, entity_id, action, requested_by, required_role, payload, reason, status, hospital_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8)
     RETURNING *`,
    [
      data.entityType, data.entityId, data.action, data.requestedBy || null,
      data.requiredRole || null, JSON.stringify(data.payload || {}), data.reason || null,
      data.hospitalId || null,
    ]
  );
  return rows[0];
}

export async function findById(id, client = pool) {
  const { rows } = await client.query(`SELECT * FROM approval_requests WHERE id = $1`, [id]);
  return rows[0] || null;
}

function buildQueueFilter({
  status,
  entityType,
  requiredRole,
  requiredRoles,
  hospitalId = null,
  platformAdmin = false,
  strictTenantIsolation = false,
} = {}) {
  const clauses = [];
  const params = [];
  let i = 1;
  if (status) { clauses.push(`status = $${i++}`); params.push(status); }
  if (entityType) { clauses.push(`entity_type = $${i++}`); params.push(entityType); }
  const roleList = (Array.isArray(requiredRoles) && requiredRoles.length
    ? requiredRoles
    : requiredRole ? [requiredRole] : []
  ).filter(Boolean);
  if (roleList.length) {
    clauses.push(`(required_role = ANY($${i++}) OR required_role IS NULL)`);
    params.push(roleList);
  }
  if (!platformAdmin && hospitalId) {
    clauses.push(
      strictTenantIsolation
        ? `hospital_id = $${i++}`
        : `(hospital_id = $${i++} OR hospital_id IS NULL)`
    );
    params.push(hospitalId);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params, nextIndex: i };
}

export async function listQueue(filters = {}, client = pool) {
  const { limit = 50, offset = 0 } = filters;
  const { where, params, nextIndex } = buildQueueFilter(filters);
  const queryParams = [...params, limit, offset];
  const { rows } = await client.query(
    `SELECT * FROM approval_requests ${where} ORDER BY created_at DESC LIMIT $${nextIndex} OFFSET $${nextIndex + 1}`,
    queryParams
  );
  return rows;
}

export async function countQueue(filters = {}, client = pool) {
  const { where, params } = buildQueueFilter(filters);
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM approval_requests ${where}`,
    params
  );
  return rows[0]?.total ?? 0;
}

export async function updateStatus(id, { status, decidedBy, decisionNote }, client = pool) {
  const { rows } = await client.query(
    `UPDATE approval_requests
     SET status = $2, decided_by = $3, decision_note = $4, decided_at = now()
     WHERE id = $1 AND status = 'pending'
     RETURNING *`,
    [id, status, decidedBy || null, decisionNote || null]
  );
  return rows[0] || null;
}

export async function updateRequiredRole(id, requiredRole, client = pool) {
  const { rows } = await client.query(
    `UPDATE approval_requests SET required_role = $2 WHERE id = $1 RETURNING *`,
    [id, requiredRole]
  );
  return rows[0] || null;
}

export async function insertAction(data, client = pool) {
  const { rows } = await client.query(
    `INSERT INTO approval_actions (approval_request_id, actor_id, action, note)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [data.approvalRequestId, data.actorId || null, data.action, data.note || null]
  );
  return rows[0];
}

export async function listActions(approvalRequestId, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM approval_actions WHERE approval_request_id = $1 ORDER BY created_at ASC`,
    [approvalRequestId]
  );
  return rows;
}
