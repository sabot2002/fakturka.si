const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { getPool } = require("./db");

async function ensureSchema() {
  const connection = await getPool().getConnection();
  try {
    for (const file of [
      "005_expense_sync.sql",
      "006_expense_remote_deletions.sql",
      "007_expense_supplier_overrides.sql",
    ]) {
      const migrationPath = path.join(__dirname, "migrations", file);
      const statements = fs.readFileSync(migrationPath, "utf8")
        .split(";")
        .map((statement) => statement.trim())
        .filter(Boolean);
      for (const statement of statements) await connection.query(statement);
    }
  } finally {
    connection.release();
  }
}

function parseJson(value) {
  if (typeof value !== "string") return value || {};
  return value ? JSON.parse(value) : {};
}

function mapExpense(row) {
  return {
    ...parseJson(row.raw_data),
    companyId: String(row.company_id),
    remoteId: String(row.remote_id),
    source: row.source,
    state: row.state,
    name: row.name,
    expenseNumber: row.expense_number,
    supplierInvoiceNumber: row.supplier_invoice_number,
    price: row.price == null ? null : Number(row.price),
    vatAmount: row.vat_amount == null ? null : Number(row.vat_amount),
    currency: row.currency,
    issueDate: row.issue_date == null ? null : Number(row.issue_date),
    dueDate: row.due_date == null ? null : Number(row.due_date),
    deliveryDate: row.delivery_date == null ? null : Number(row.delivery_date),
    receivedAt: row.received_at == null ? null : Number(row.received_at),
    paidAt: row.paid_at == null ? null : Number(row.paid_at),
    approvalStatus: row.approval_status,
    remoteDeletedAt: row.remote_deleted_at instanceof Date
      ? row.remote_deleted_at.toISOString()
      : row.remote_deleted_at ? String(row.remote_deleted_at) : null,
    localSupplierOverride: row.local_supplier_id
      ? {
        id: String(row.local_supplier_id),
        name: String(row.local_supplier_name || ""),
        ico: String(row.local_supplier_ico || ""),
      }
      : null,
    syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : String(row.synced_at),
  };
}

function mapAttachment(row) {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    remoteId: row.linked_remote_id || row.remote_id || null,
    sourceType: row.source_type,
    filename: row.filename,
    contentType: row.content_type,
    sha256: row.sha256,
    byteLength: Number(row.byte_length),
    messageId: row.email_message_id || null,
    from: row.email_from || null,
    subject: row.email_subject || null,
    receivedAt: row.email_received_at instanceof Date
      ? row.email_received_at.toISOString()
      : row.email_received_at ? String(row.email_received_at) : null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function sqlDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Záznam obsahuje neplatný dátum.");
  return date.toISOString().slice(0, 19).replace("T", " ");
}

async function upsertRemoteExpenses(companyId, expenses) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    for (const expense of expenses) {
      await connection.execute(
        `INSERT INTO fakturuj_expenses (
          company_id, remote_id, source, state, name, expense_number,
          supplier_invoice_number, price, vat_amount, currency, issue_date,
          due_date, delivery_date, received_at, paid_at, approval_status,
          raw_data, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          source = VALUES(source),
          state = VALUES(state),
          name = VALUES(name),
          expense_number = VALUES(expense_number),
          supplier_invoice_number = VALUES(supplier_invoice_number),
          price = VALUES(price),
          vat_amount = VALUES(vat_amount),
          currency = VALUES(currency),
          issue_date = VALUES(issue_date),
          due_date = VALUES(due_date),
          delivery_date = VALUES(delivery_date),
          received_at = VALUES(received_at),
          paid_at = VALUES(paid_at),
          approval_status = VALUES(approval_status),
          raw_data = VALUES(raw_data),
          synced_at = VALUES(synced_at)`,
        [
          String(companyId),
          expense.remoteId,
          expense.source,
          expense.state,
          expense.name.slice(0, 512),
          expense.expenseNumber.slice(0, 128),
          expense.supplierInvoiceNumber.slice(0, 128),
          expense.price,
          expense.vatAmount,
          expense.currency,
          expense.issueDate,
          expense.dueDate,
          expense.deliveryDate,
          expense.receivedAt,
          expense.paidAt,
          expense.approvalStatus,
          JSON.stringify(expense.rawData),
          sqlDateTime(expense.syncedAt),
        ],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listRemoteExpenses(companyId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT e.*, d.deleted_at AS remote_deleted_at,
              s.supplier_id AS local_supplier_id,
              s.supplier_name AS local_supplier_name,
              s.supplier_ico AS local_supplier_ico
       FROM fakturuj_expenses e
       LEFT JOIN expense_remote_deletions d
         ON d.company_id = e.company_id AND d.remote_id = e.remote_id
       LEFT JOIN expense_supplier_overrides s
         ON s.company_id = e.company_id AND s.remote_id = e.remote_id
       WHERE e.company_id = ?
       ORDER BY COALESCE(e.issue_date, e.received_at, 0) DESC, e.remote_id DESC`,
      [String(companyId)],
    );
    return rows.map(mapExpense);
  } finally {
    connection.release();
  }
}

async function getRemoteExpense(companyId, remoteId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT e.*, d.deleted_at AS remote_deleted_at,
              s.supplier_id AS local_supplier_id,
              s.supplier_name AS local_supplier_name,
              s.supplier_ico AS local_supplier_ico
       FROM fakturuj_expenses e
       LEFT JOIN expense_remote_deletions d
         ON d.company_id = e.company_id AND d.remote_id = e.remote_id
       LEFT JOIN expense_supplier_overrides s
         ON s.company_id = e.company_id AND s.remote_id = e.remote_id
       WHERE e.company_id = ? AND e.remote_id = ? LIMIT 1`,
      [String(companyId), String(remoteId)],
    );
    return rows[0] ? mapExpense(rows[0]) : null;
  } finally {
    connection.release();
  }
}

async function setRemoteExpenseSupplierOverride(companyId, remoteId, supplier) {
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      `INSERT INTO expense_supplier_overrides (
         company_id, remote_id, supplier_id, supplier_name, supplier_ico
       ) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         supplier_id = VALUES(supplier_id),
         supplier_name = VALUES(supplier_name),
         supplier_ico = VALUES(supplier_ico)`,
      [
        String(companyId),
        String(remoteId),
        String(supplier.id),
        String(supplier.name).slice(0, 255),
        String(supplier.ico || "").slice(0, 32),
      ],
    );
  } finally {
    connection.release();
  }
}

async function clearRemoteExpenseSupplierOverride(companyId, remoteId) {
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      "DELETE FROM expense_supplier_overrides WHERE company_id = ? AND remote_id = ?",
      [String(companyId), String(remoteId)],
    );
  } finally {
    connection.release();
  }
}

async function updateRemoteExpenseState(companyId, remoteId, state, paidAt) {
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      `UPDATE fakturuj_expenses
       SET state = ?, paid_at = ?,
           raw_data = JSON_SET(raw_data, '$.state', ?, '$.paidAt', ?),
           synced_at = UTC_TIMESTAMP()
       WHERE company_id = ? AND remote_id = ?`,
      [state, paidAt, state, paidAt, String(companyId), String(remoteId)],
    );
  } finally {
    connection.release();
  }
}

async function hasArchivedExpenseDocument(companyId, remoteId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT id FROM expense_attachments
       WHERE company_id = ? AND (remote_id = ? OR linked_remote_id = ?)
       LIMIT 1`,
      [String(companyId), String(remoteId), String(remoteId)],
    );
    return rows.length > 0;
  } finally {
    connection.release();
  }
}

async function markRemoteExpenseDeleted(companyId, remoteId, deletedAt = new Date().toISOString()) {
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      `INSERT INTO expense_remote_deletions (company_id, remote_id, deleted_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)`,
      [String(companyId), String(remoteId), sqlDateTime(deletedAt)],
    );
  } finally {
    connection.release();
  }
}

async function listAttachments(companyId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT id, company_id, remote_id, linked_remote_id, source_type, filename, content_type,
              sha256, byte_length, email_message_id, email_from, email_subject,
              email_received_at, created_at
       FROM expense_attachments
       WHERE company_id = ?
       ORDER BY created_at DESC, id DESC`,
      [String(companyId)],
    );
    return rows.map(mapAttachment);
  } finally {
    connection.release();
  }
}

async function findAttachment(identity) {
  const connection = await getPool().getConnection();
  try {
    let rows;
    if (identity.sourceType === "EMAIL") {
      [rows] = await connection.execute(
        `SELECT id FROM expense_attachments
         WHERE company_id = ? AND source_type = ?
           AND mailbox_uid_validity = ? AND mailbox_uid = ? AND attachment_index = ?
         LIMIT 1`,
        [
          String(identity.companyId),
          identity.sourceType,
          String(identity.uidValidity),
          Number(identity.uid),
          Number(identity.attachmentIndex),
        ],
      );
    } else {
      [rows] = await connection.execute(
        `SELECT id FROM expense_attachments
         WHERE company_id = ? AND source_type = ? AND remote_id = ? AND attachment_index = ?
         LIMIT 1`,
        [
          String(identity.companyId),
          identity.sourceType,
          String(identity.remoteId),
          Number(identity.attachmentIndex || 0),
        ],
      );
    }
    return rows[0] || null;
  } finally {
    connection.release();
  }
}

async function insertAttachment(input, identity) {
  const connection = await getPool().getConnection();
  const id = crypto.randomUUID();
  try {
    const result = await connection.execute(
      `INSERT INTO expense_attachments (
        id, company_id, remote_id, source_type, mailbox_uid_validity, mailbox_uid,
        attachment_index, filename, content_type, relative_path, sha256, byte_length,
        email_message_id, email_from, email_subject, email_received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE id = id`,
      [
        id,
        String(input.companyId),
        identity.remoteId || null,
        identity.sourceType,
        identity.uidValidity == null ? null : String(identity.uidValidity),
        identity.uid == null ? null : Number(identity.uid),
        identity.attachmentIndex == null ? null : Number(identity.attachmentIndex),
        input.filename.slice(0, 255),
        input.file.contentType,
        input.file.relativePath,
        input.file.sha256,
        input.file.byteLength,
        input.email?.messageId || null,
        input.email?.from || null,
        input.email?.subject || null,
        sqlDateTime(input.email?.receivedAt),
      ],
    );
    let rows;
    if (identity.sourceType === "EMAIL") {
      [rows] = await connection.execute(
        `SELECT id FROM expense_attachments
         WHERE company_id = ? AND source_type = ?
           AND mailbox_uid_validity = ? AND mailbox_uid = ? AND attachment_index = ?
         LIMIT 1`,
        [
          String(input.companyId),
          identity.sourceType,
          String(identity.uidValidity),
          Number(identity.uid),
          Number(identity.attachmentIndex),
        ],
      );
    } else {
      [rows] = await connection.execute(
        `SELECT id FROM expense_attachments
         WHERE company_id = ? AND source_type = ? AND remote_id = ? AND attachment_index = ?
         LIMIT 1`,
        [
          String(input.companyId),
          identity.sourceType,
          String(identity.remoteId),
          Number(identity.attachmentIndex || 0),
        ],
      );
    }
    return {
      id: String(rows[0]?.id || id),
      created: result[0].affectedRows === 1,
    };
  } finally {
    connection.release();
  }
}

async function addEmailAttachment(input) {
  return insertAttachment(input, {
    sourceType: "EMAIL",
    uidValidity: input.uidValidity,
    uid: input.uid,
    attachmentIndex: input.attachmentIndex,
  });
}

async function addRemoteAttachment(input) {
  return insertAttachment(input, {
    sourceType: input.sourceType,
    remoteId: input.remoteId,
    attachmentIndex: 0,
  });
}

async function hasRemoteAttachment(companyId, remoteId, sourceType) {
  return Boolean(await findAttachment({
    companyId,
    remoteId,
    sourceType,
    attachmentIndex: 0,
  }));
}

async function getAttachment(companyId, attachmentId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM expense_attachments WHERE company_id = ? AND id = ? LIMIT 1",
      [String(companyId), String(attachmentId)],
    );
    if (!rows[0]) return null;
    return { ...mapAttachment(rows[0]), relativePath: rows[0].relative_path };
  } finally {
    connection.release();
  }
}

async function getAttachmentById(attachmentId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM expense_attachments WHERE id = ? LIMIT 1",
      [String(attachmentId)],
    );
    if (!rows[0]) return null;
    return { ...mapAttachment(rows[0]), relativePath: rows[0].relative_path };
  } finally {
    connection.release();
  }
}

async function linkAttachment(companyId, attachmentId, remoteId) {
  const connection = await getPool().getConnection();
  try {
    const [expenseRows] = await connection.execute(
      "SELECT remote_id FROM fakturuj_expenses WHERE company_id = ? AND remote_id = ? LIMIT 1",
      [String(companyId), String(remoteId)],
    );
    if (!expenseRows[0]) return false;
    const [result] = await connection.execute(
      `UPDATE expense_attachments
       SET linked_remote_id = ?
       WHERE company_id = ? AND id = ? AND source_type = 'EMAIL'`,
      [String(remoteId), String(companyId), String(attachmentId)],
    );
    return result.affectedRows > 0;
  } finally {
    connection.release();
  }
}

async function getSyncState(companyId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM expense_sync_state WHERE company_id = ? LIMIT 1",
      [String(companyId)],
    );
    return rows[0] || {};
  } finally {
    connection.release();
  }
}

async function updateImapProgress(companyId, uidValidity, uid, syncedAt) {
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      `INSERT INTO expense_sync_state (company_id, imap_uid_validity, imap_last_uid, last_imap_sync_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         imap_last_uid = IF(
           imap_uid_validity = VALUES(imap_uid_validity),
           GREATEST(imap_last_uid, VALUES(imap_last_uid)),
           VALUES(imap_last_uid)
         ),
         imap_uid_validity = VALUES(imap_uid_validity),
         last_imap_sync_at = VALUES(last_imap_sync_at)`,
      [String(companyId), String(uidValidity), Number(uid), sqlDateTime(syncedAt)],
    );
  } finally {
    connection.release();
  }
}

async function setChannelSyncResult(companyId, channel, result) {
  if (!["api", "imap"].includes(channel)) throw new Error("Neplatný kanál synchronizácie.");
  const syncedAtColumn = channel === "api" ? "last_api_sync_at" : "last_imap_sync_at";
  const errorColumn = channel === "api" ? "last_api_error" : "last_imap_error";
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      `INSERT INTO expense_sync_state (company_id, ${syncedAtColumn}, ${errorColumn})
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         ${syncedAtColumn} = COALESCE(VALUES(${syncedAtColumn}), ${syncedAtColumn}),
         ${errorColumn} = VALUES(${errorColumn})`,
      [
        String(companyId),
        result.syncedAt ? sqlDateTime(result.syncedAt) : null,
        result.error || null,
      ],
    );
  } finally {
    connection.release();
  }
}

async function claimAutomaticSync(companyId) {
  const connection = await getPool().getConnection();
  try {
    const [result] = await connection.execute(
      `INSERT INTO expense_sync_state (company_id, last_auto_sync_at)
       VALUES (?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE
         last_auto_sync_at = IF(
           last_auto_sync_at IS NULL
           OR last_auto_sync_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE),
           UTC_TIMESTAMP(),
           last_auto_sync_at
         )`,
      [String(companyId)],
    );
    return result.affectedRows > 0;
  } finally {
    connection.release();
  }
}

module.exports = {
  addEmailAttachment,
  addRemoteAttachment,
  claimAutomaticSync,
  clearRemoteExpenseSupplierOverride,
  ensureSchema,
  getAttachment,
  getAttachmentById,
  getRemoteExpense,
  getSyncState,
  hasArchivedExpenseDocument,
  hasRemoteAttachment,
  linkAttachment,
  listAttachments,
  listRemoteExpenses,
  markRemoteExpenseDeleted,
  setChannelSyncResult,
  setRemoteExpenseSupplierOverride,
  updateRemoteExpenseState,
  updateImapProgress,
  upsertRemoteExpenses,
};
