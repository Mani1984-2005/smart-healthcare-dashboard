import pool from '../config/db.js';

export async function nextInvoiceNumber(client = pool) {
  const year = new Date().getFullYear();
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(SUBSTRING(invoice_number FROM 10)::INT), 0) + 1 AS next
     FROM invoices WHERE invoice_number LIKE $1`,
    [`INV-${year}-%`]
  );
  return `INV-${year}-${String(rows[0].next).padStart(6, '0')}`;
}

export async function insertInvoice(data, client = pool) {
  const { rows } = await client.query(
    `INSERT INTO invoices (
       invoice_number, patient_id, prescription_id, status, currency,
       subtotal_amount, tax_rate, tax_amount, discount_amount, total_amount, due_date, notes, hospital_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      data.invoiceNumber, data.patientId, data.prescriptionId, data.status, data.currency,
      data.subtotalAmount, data.taxRate, data.taxAmount, data.discountAmount,
      data.totalAmount, data.dueDate, data.notes, data.hospitalId ?? null,
    ]
  );
  return rows[0];
}

export async function insertLineItem(data, client = pool) {
  const { rows } = await client.query(
    `INSERT INTO invoice_line_items (invoice_id, item_type, reference_id, description, quantity, unit_price, amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING *`,
    [data.invoiceId, data.itemType, data.referenceId, data.description, data.quantity, data.unitPrice, data.amount]
  );
  return rows[0];
}

export async function findInvoiceById(id, client = pool) {
  const { rows } = await client.query(`SELECT * FROM invoices WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function findLineItemsByInvoice(invoiceId, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM invoice_line_items WHERE invoice_id = $1 ORDER BY created_at`,
    [invoiceId]
  );
  return rows;
}

export async function listInvoicesByPatient(patientId, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM invoices WHERE patient_id = $1 ORDER BY created_at DESC`,
    [patientId]
  );
  return rows;
}

export async function updateInvoiceStatus(id, { status, amountPaid }, client = pool) {
  const { rows } = await client.query(
    `UPDATE invoices SET status = COALESCE($2, status), amount_paid = COALESCE($3, amount_paid)
     WHERE id = $1 RETURNING *`,
    [id, status, amountPaid]
  );
  return rows[0] || null;
}

export async function findPriceForItem(itemType, itemKey, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM price_list WHERE item_type = $1 AND item_key = $2`,
    [itemType, itemKey]
  );
  return rows[0] || null;
}

export async function findPrescriptionForBilling(prescriptionId, client = pool) {
  const { rows } = await client.query(`SELECT * FROM prescriptions WHERE id = $1`, [prescriptionId]);
  return rows[0] || null;
}

export async function findExistingInvoiceForPrescription(prescriptionId, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM invoices WHERE prescription_id = $1 AND status != 'void' ORDER BY created_at DESC LIMIT 1`,
    [prescriptionId]
  );
  return rows[0] || null;
}

function buildListFilters({ hospitalId, platformAdmin, strictMode, patientId, status, search }) {
  const conditions = [];
  const params = [];
  if (patientId) {
    params.push(patientId);
    conditions.push(`i.patient_id = $${params.length}`);
  }
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `i.hospital_id = $${params.length}`
        : `(i.hospital_id = $${params.length} OR i.hospital_id IS NULL)`
    );
  }
  if (status) {
    params.push(status);
    conditions.push(`i.status = $${params.length}`);
  }
  if (search) {
    params.push(`%${String(search).replace(/[%_]/g, '\\$&')}%`);
    conditions.push(
      `(i.invoice_number ILIKE $${params.length} ESCAPE '\\' OR p.full_name ILIKE $${params.length} ESCAPE '\\' OR p.mrn ILIKE $${params.length} ESCAPE '\\')`
    );
  }
  return { conditions, params };
}

export async function listInvoices(filters = {}, client = pool) {
  const { limit = 25, offset = 0 } = filters;
  const { conditions, params } = buildListFilters(filters);
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const listParams = [...params, limit, offset];
  const [rowsRes, countRes] = await Promise.all([
    client.query(
      `SELECT i.*, p.full_name AS patient_name, p.mrn AS patient_mrn
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
       ${whereSql}
       ORDER BY i.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams
    ),
    client.query(
      `SELECT COUNT(*)::int AS total
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
       ${whereSql}`,
      params
    ),
  ]);
  return { rows: rowsRes.rows, total: countRes.rows[0].total };
}

export async function summarizeInvoices(filters = {}, client = pool) {
  const { conditions, params } = buildListFilters({
    ...filters,
    status: undefined,
    search: undefined,
  });
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await client.query(
    `SELECT
       COALESCE(SUM(i.amount_paid), 0)::numeric AS collected,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('void', 'refunded')
         THEN GREATEST(i.total_amount - i.amount_paid, 0) ELSE 0 END), 0)::numeric AS outstanding,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('void', 'refunded') THEN i.total_amount ELSE 0 END), 0)::numeric AS billed,
       COUNT(*)::int AS invoice_count,
       COALESCE(ROUND(AVG(CASE WHEN i.status = 'paid'
         THEN EXTRACT(EPOCH FROM (i.updated_at - i.created_at)) / 86400 END)::numeric, 1), 0) AS avg_days_to_pay
     FROM invoices i
     ${whereSql}`,
    params
  );
  return rows[0];
}

export async function findInvoiceByIdWithPatient(id, client = pool) {
  const { rows } = await client.query(
    `SELECT i.*, p.full_name AS patient_name, p.mrn AS patient_mrn
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     WHERE i.id = $1`,
    [id]
  );
  return rows[0] || null;
}
