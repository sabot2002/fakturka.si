const crypto = require("crypto");
const { getPool } = require("./db");
const documentDataStore = require("./documentDataStore");
const { normalizeAccountingYear } = require("./documentNumbering");

class DocumentStoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "DocumentStoreError";
    this.status = status;
  }
}

function parseJson(value) {
  if (typeof value === "string") return JSON.parse(value);
  return value || {};
}

function parseAmount(value, fieldName) {
  if (value && typeof value === "object") value = value["#text"] || 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new DocumentStoreError(`Neplatná suma: ${fieldName}.`);
    return value;
  }
  const normalized = String(value ?? "0").replace(/\s/g, "").replace(/[^\d,.-]/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  let numeric = normalized;

  if (lastComma >= 0 && lastDot >= 0) {
    numeric = lastComma > lastDot
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "");
  } else if (lastComma >= 0) {
    numeric = normalized.replace(",", ".");
  }

  const amount = Number(numeric);
  if (!Number.isFinite(amount)) throw new DocumentStoreError(`Neplatná suma: ${fieldName}.`);
  return amount;
}

function parseRouteId(routeId) {
  const separator = String(routeId).indexOf("_");
  if (separator <= 0 || separator === String(routeId).length - 1) return null;
  return {
    companyId: String(routeId).slice(0, separator),
    number: String(routeId).slice(separator + 1),
  };
}

function asDate(value, fieldName, required = false) {
  if (!value && !required) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new DocumentStoreError(`Neplatný dátum: ${fieldName}.`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new DocumentStoreError(`Neplatný dátum: ${fieldName}.`);
  }
  return value;
}

function normalizeItems(itemsValue) {
  let items = itemsValue?.item || [];
  if (!Array.isArray(items)) items = [items];
  if (items.length === 0) throw new DocumentStoreError("Ponuka musí obsahovať aspoň jednu položku.");

  return items.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DocumentStoreError(`Položka ${index + 1} má neplatný formát.`);
    }

    const description = String(item.description || "").trim();
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.price);
    const discount = Number(item.discount || 0);
    const vatRate = Number(item.vat || 0);

    if (!description) throw new DocumentStoreError(`Položka ${index + 1} nemá popis.`);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new DocumentStoreError(`Položka ${index + 1} má neplatné množstvo.`);
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new DocumentStoreError(`Položka ${index + 1} má neplatnú cenu.`);
    }
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
      throw new DocumentStoreError(`Položka ${index + 1} má neplatnú zľavu.`);
    }
    if (!Number.isFinite(vatRate) || vatRate < 0) {
      throw new DocumentStoreError(`Položka ${index + 1} má neplatnú sadzbu DPH.`);
    }

    return {
      position: index + 1,
      code: item.code ? String(item.code) : null,
      description,
      quantity,
      unit: String(item.unit || "ks"),
      unitPrice,
      discount,
      vatRate,
      lineTotal: parseAmount(item.total || 0, `položka ${index + 1}`),
      metadata: {
        isGrouped: Boolean(item.isGrouped),
        originalItems: item.originalItems || null,
      },
    };
  });
}

function numberFromSummary(summary, key) {
  return parseAmount(summary?.[key] || 0, key);
}

function getAdvanceInvoiceTotal(document) {
  const candidates = [
    document?.summary?.advanceRequested,
    document?.summary?.advancePayment,
    document?.summary?.grandTotal,
    document?.advanceRequested,
    document?.advancePayment,
    document?.grandTotal,
  ];
  for (const candidate of candidates) {
    if (candidate == null) continue;
    let amount;
    try {
      amount = parseAmount(candidate, "suma zálohovej faktúry");
    } catch (error) {
      if (error instanceof DocumentStoreError) continue;
      throw error;
    }
    if (amount > 0) return amount;
  }
  return 0;
}

function getAdvanceInvoiceAmounts(document) {
  const advanceRequestedAmount = getAdvanceInvoiceTotal(document);
  const paidTotal = Math.max(
    Number(document?.paidTotal) || 0,
    Number(document?.remotePaidTotal) || 0,
  );
  const remoteState = String(document?.remoteStatus || "").toUpperCase();
  const isPaid = document?.isPaid === true
    || document?.isPaid === "true"
    || ["PAID", "CONVERTED_TO_INVOICE"].includes(remoteState);
  const advancePaymentAmount = advanceRequestedAmount > 0
    ? Math.min(
      advanceRequestedAmount,
      isPaid ? Math.max(paidTotal, advanceRequestedAmount) : paidTotal,
    )
    : 0;

  return { advanceRequestedAmount, advancePaymentAmount };
}

function makeRouteId(companyId, number) {
  return `${companyId}_${number}`;
}

function sqlTimestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new DocumentStoreError("Doklad obsahuje neplatný dátum.");
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function mapDocument(row, relations) {
  const metadata = parseJson(row.metadata);
  const issueDate = row.issue_date instanceof Date
    ? row.issue_date.toISOString().slice(0, 10)
    : String(row.issue_date).slice(0, 10);
  const createdAt = documentDataStore.toIsoString(row.created_at);
  const currency = row.currency || "EUR";
  const formatTotal = (value) => `${Number(value || 0).toFixed(2)}${currency === "EUR" ? " €" : ` ${currency}`}`;
  const summary = {
    ...(metadata.summary || {}),
    subtotal: formatTotal(row.subtotal),
    discountTotal: formatTotal(row.discount_total),
    vatTotal: formatTotal(row.vat_total),
    grandTotal: formatTotal(row.grand_total),
  };
  const docType = row.doc_type;
  const typeNames = {
    CP: "Cenová ponuka",
    ZP: "Zálohová faktúra",
    PP: "Preberací protokol",
    VF: "Vyúčtovacia faktúra",
    DP: "Dobropis",
    DDP: "Daňový doklad k prijatej platbe",
  };

  return {
    ...metadata,
    number: row.document_number,
    displayNumber: row.remote_number || row.document_number,
    docType,
    type: typeNames[docType] || "Dokument",
    date: createdAt,
    issueDate,
    accountingYear: String(row.accounting_year || metadata.accountingYear || issueDate.slice(0, 4)),
    deliveryDate: row.delivery_date instanceof Date
      ? row.delivery_date.toISOString().slice(0, 10)
      : row.delivery_date ? String(row.delivery_date).slice(0, 10) : null,
    validUntil: row.valid_until instanceof Date
      ? row.valid_until.toISOString().slice(0, 10)
      : row.valid_until ? String(row.valid_until).slice(0, 10) : null,
    currency,
    companyId: row.company_id,
    clientId: row.client_id,
    remoteId: row.remote_id,
    remoteNumber: row.remote_number,
    remoteStatus: row.remote_status,
    isLocked: Boolean(row.is_locked),
    isPaid: Boolean(row.is_paid),
    createdBy: row.created_by,
    remoteChangesPending: Boolean(row.remote_changes_pending),
    remoteTaxDocumentMayExist: Boolean(row.remote_tax_document_may_exist),
    paidAt: documentDataStore.toIsoString(row.paid_at),
    emailSentAt: documentDataStore.toIsoString(row.email_sent_at),
    xmlDeliveryStatus: row.xml_delivery_status || null,
    xmlDeliveryRecipient: row.xml_delivery_recipient || null,
    xmlSentAt: documentDataStore.toIsoString(row.xml_sent_at),
    companySnapshot: relations.companySnapshot,
    clientSnapshot: relations.clientSnapshot,
    items: { item: relations.items },
    summary,
  };
}

async function findRow(connection, routeId, lock = false) {
  const parsed = parseRouteId(routeId);
  if (!parsed) return null;
  const [rows] = await connection.execute(
    `SELECT * FROM documents
     WHERE company_id = ? AND document_number = ?
     LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [parsed.companyId, parsed.number],
  );
  return rows[0] || null;
}

async function getByRouteId(routeId) {
  const connection = await getPool().getConnection();
  try {
    const row = await findRow(connection, routeId);
    if (!row) return null;
    const [document] = await mapDocumentRows(connection, [row]);
    return document;
  } finally {
    connection.release();
  }
}

async function mapDocumentRows(connection, rows) {
  const relations = await documentDataStore.loadDocumentRelations(connection, rows);
  return rows.map((row) => mapDocument(row, relations.get(String(row.id))));
}

async function list(year = "all") {
  if (year !== "all" && !/^\d{4}$/.test(year)) {
    throw new DocumentStoreError("Neplatný rok dokumentov.");
  }

  const connection = await getPool().getConnection();
  try {
    let rows;
    if (year === "all") {
      [rows] = await connection.execute(
        "SELECT * FROM documents WHERE doc_type = 'CP' ORDER BY issue_date DESC, created_at DESC",
      );
    } else {
      [rows] = await connection.execute(
        "SELECT * FROM documents WHERE doc_type = 'CP' AND accounting_year = ? ORDER BY issue_date DESC, created_at DESC",
        [Number(year)],
      );
    }

    const documents = await mapDocumentRows(connection, rows);
    return documents.map((doc) => {
      return {
        number: doc.number,
        displayNumber: doc.displayNumber,
        docType: doc.docType,
        type: doc.type,
        jobName: doc.jobName || "",
        date: doc.issueDate,
        accountingYear: doc.accountingYear,
        createdAt: doc.date,
        grandTotal: doc.summary?.grandTotal || "0.00 €",
        clientId: doc.clientId,
        companyId: doc.companyId,
        isLocked: doc.isLocked,
        isPaid: doc.isPaid,
        parentDocument: doc.parentDocument || null,
        createdBy: doc.createdBy,
        remoteStatus: doc.remoteStatus,
        remoteId: doc.remoteId,
        remoteNumber: doc.remoteNumber,
        emailSentAt: doc.emailSentAt || null,
        xmlDeliveryStatus: doc.xmlDeliveryStatus || null,
      };
    });
  } finally {
    connection.release();
  }
}

async function listYears() {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT DISTINCT accounting_year FROM documents WHERE accounting_year IS NOT NULL ORDER BY accounting_year DESC",
    );
    return rows.map((row) => String(row.accounting_year));
  } finally {
    connection.release();
  }
}

async function listRemoteDocuments() {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM documents WHERE remote_id IS NOT NULL AND remote_id <> ''",
    );
    return await mapDocumentRows(connection, rows);
  } finally {
    connection.release();
  }
}

async function getCompanyDocumentNumbers(companyId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT document_number, remote_number FROM documents WHERE company_id = ?",
      [String(companyId)],
    );
    const [paymentRows] = await connection.execute(
      "SELECT tax_document_number FROM advance_payments WHERE company_id = ? AND tax_document_number IS NOT NULL",
      [String(companyId)],
    );
    return [
      ...rows.flatMap((row) => [row.document_number, row.remote_number].filter(Boolean)),
      ...paymentRows.map((row) => row.tax_document_number),
    ];
  } finally {
    connection.release();
  }
}

function mapAdvancePayment(row) {
  if (!row) return null;
  return {
    id: row.id,
    requestId: row.request_id,
    companyId: row.company_id,
    advanceInvoiceNumber: row.advance_invoice_number,
    paymentDate: row.payment_date instanceof Date
      ? row.payment_date.toISOString().slice(0, 10)
      : String(row.payment_date).slice(0, 10),
    amount: Number(row.amount),
    taxDocumentNumber: row.tax_document_number,
    recordedAt: row.recorded_at instanceof Date ? row.recorded_at.toISOString() : row.recorded_at,
    metadata: parseJson(row.metadata),
  };
}

async function getAdvancePaymentSummary(companyId, advanceInvoiceNumber) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT company_id, advance_invoice_number, invoice_total, paid_total
       FROM advance_payment_accounts
       WHERE company_id = ? AND advance_invoice_number = ?
       LIMIT 1`,
      [String(companyId), String(advanceInvoiceNumber)],
    );
    if (!rows[0]) return { paidTotal: 0, invoiceTotal: null, paymentCount: 0 };

    const [countRows] = await connection.execute(
      `SELECT COUNT(*) AS payment_count
       FROM advance_payments
       WHERE company_id = ? AND advance_invoice_number = ?`,
      [String(companyId), String(advanceInvoiceNumber)],
    );
    return {
      paidTotal: Number(rows[0].paid_total),
      invoiceTotal: Number(rows[0].invoice_total),
      paymentCount: Number(countRows[0].payment_count),
    };
  } finally {
    connection.release();
  }
}

async function listAdvancePaymentSummaries() {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT a.company_id, a.advance_invoice_number, a.invoice_total, a.paid_total,
              COUNT(p.id) AS payment_count
       FROM advance_payment_accounts a
       LEFT JOIN advance_payments p
         ON p.company_id = a.company_id
        AND p.advance_invoice_number = a.advance_invoice_number
       GROUP BY a.company_id, a.advance_invoice_number, a.invoice_total, a.paid_total`,
    );
    return rows.map((row) => ({
      companyId: String(row.company_id),
      advanceInvoiceNumber: row.advance_invoice_number,
      invoiceTotal: Number(row.invoice_total),
      paidTotal: Number(row.paid_total),
      paymentCount: Number(row.payment_count),
    }));
  } finally {
    connection.release();
  }
}

async function listAdvancePayments(companyId, advanceInvoiceNumber) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT * FROM advance_payments
       WHERE company_id = ? AND advance_invoice_number = ?
       ORDER BY payment_date, recorded_at`,
      [String(companyId), String(advanceInvoiceNumber)],
    );
    return rows.map(mapAdvancePayment);
  } finally {
    connection.release();
  }
}

async function assignAdvancePaymentTaxDocument(input) {
  const companyId = String(input.companyId);
  const advanceInvoiceNumber = String(input.advanceInvoiceNumber);
  const paymentId = String(input.paymentId);
  const taxDocumentNumber = String(input.taxDocumentNumber || "");
  if (!companyId || !advanceInvoiceNumber || !paymentId || !taxDocumentNumber) {
    throw new DocumentStoreError("Chýbajú údaje daňového dokladu.");
  }
  if (taxDocumentNumber.length > 80) {
    throw new DocumentStoreError("Číslo daňového dokladu je príliš dlhé.");
  }

  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT * FROM advance_payments
       WHERE id = ? AND company_id = ? AND advance_invoice_number = ?
       LIMIT 1 FOR UPDATE`,
      [paymentId, companyId, advanceInvoiceNumber],
    );
    if (!rows[0]) throw new DocumentStoreError("Platba sa nenašla.", 404);

    const payment = mapAdvancePayment(rows[0]);
    if (payment.taxDocumentNumber) {
      await connection.commit();
      return payment;
    }

    await connection.execute(
      `UPDATE advance_payments
       SET tax_document_number = ?
       WHERE id = ? AND company_id = ? AND advance_invoice_number = ?`,
      [taxDocumentNumber, paymentId, companyId, advanceInvoiceNumber],
    );
    await connection.commit();
    return { ...payment, taxDocumentNumber };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getAdvancePaymentByRequestId(requestId) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM advance_payments WHERE request_id = ? LIMIT 1",
      [String(requestId)],
    );
    return mapAdvancePayment(rows[0]);
  } finally {
    connection.release();
  }
}

async function recordAdvancePayment(input) {
  const companyId = String(input.companyId);
  const advanceInvoiceNumber = String(input.advanceInvoiceNumber);
  const requestId = String(input.requestId);
  const paymentDate = asDate(input.paymentDate, "prijatia platby", true);
  const amount = Number(input.amount);
  const invoiceTotal = Number(input.invoiceTotal);
  if (!companyId || !advanceInvoiceNumber || !requestId) {
    throw new DocumentStoreError("Chýbajú údaje platby.");
  }
  if (requestId.length > 36 || !/^[A-Za-z0-9-]+$/.test(requestId)) {
    throw new DocumentStoreError("Kľúč platby má neplatný formát.");
  }
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-8) {
    throw new DocumentStoreError("Suma platby musí byť kladná a zaokrúhlená na centy.");
  }
  if (!Number.isFinite(invoiceTotal) || invoiceTotal <= 0) {
    throw new DocumentStoreError("Zálohová faktúra nemá platnú sumu.");
  }
  if (input.taxDocumentNumber && String(input.taxDocumentNumber).length > 80) {
    throw new DocumentStoreError("Číslo daňového dokladu je príliš dlhé.");
  }

  const pool = getPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO advance_payment_accounts (company_id, advance_invoice_number, invoice_total)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE company_id = VALUES(company_id)`,
      [companyId, advanceInvoiceNumber, invoiceTotal.toFixed(2)],
    );

    const [existingRows] = await connection.execute(
      "SELECT * FROM advance_payments WHERE request_id = ? LIMIT 1",
      [requestId],
    );
    if (existingRows[0]) {
      const existing = mapAdvancePayment(existingRows[0]);
      if (existing.companyId !== companyId
        || existing.advanceInvoiceNumber !== advanceInvoiceNumber
        || existing.paymentDate !== paymentDate
        || Math.abs(existing.amount - amount) > 0.001) {
        throw new DocumentStoreError("Kľúč opakovanej požiadavky už patrí inej platbe.", 409);
      }
      const [summaryRows] = await connection.execute(
        `SELECT invoice_total, paid_total
         FROM advance_payment_accounts
         WHERE company_id = ? AND advance_invoice_number = ?
         LIMIT 1`,
        [companyId, advanceInvoiceNumber],
      );
      if (Math.abs(Number(summaryRows[0]?.invoice_total) - invoiceTotal) > 0.01) {
        throw new DocumentStoreError("Suma zálohovej faktúry sa zmenila po zaevidovaní platby.", 409);
      }
      const paidTotal = Number(summaryRows[0]?.paid_total || 0);
      await connection.commit();
      return {
        payment: existing,
        paidTotal,
        remainingAmount: Math.max(0, Number((invoiceTotal - paidTotal).toFixed(2))),
        isPaid: paidTotal >= invoiceTotal - 0.001,
        duplicate: true,
      };
    }

    const [accountRows] = await connection.execute(
      `SELECT invoice_total FROM advance_payment_accounts
       WHERE company_id = ? AND advance_invoice_number = ?
       FOR UPDATE`,
      [companyId, advanceInvoiceNumber],
    );
    if (!accountRows[0] || Math.abs(Number(accountRows[0].invoice_total) - invoiceTotal) > 0.01) {
      throw new DocumentStoreError("Suma zálohovej faktúry sa zmenila po zaevidovaní platby.", 409);
    }
    const [totalRows] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS paid_total
       FROM advance_payments
       WHERE company_id = ? AND advance_invoice_number = ?`,
      [companyId, advanceInvoiceNumber],
    );
    const previousPaid = Number(totalRows[0].paid_total);
    const remaining = Math.max(0, Number((invoiceTotal - previousPaid).toFixed(2)));
    if (amount > remaining + 0.001) {
      throw new DocumentStoreError(`Platba presahuje zostávajúcu sumu ${remaining.toFixed(2)} €.`, 409);
    }

    const paymentId = crypto.randomUUID();
    await connection.execute(
      `INSERT INTO advance_payments (
        id, request_id, company_id, advance_invoice_number, payment_date,
        amount, tax_document_number, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        paymentId,
        requestId,
        companyId,
        advanceInvoiceNumber,
        paymentDate,
        amount.toFixed(2),
        input.taxDocumentNumber || null,
        JSON.stringify(input.metadata || {}),
      ],
    );

    const paidTotal = Number((previousPaid + amount).toFixed(2));
    const remainingAmount = Math.max(0, Number((invoiceTotal - paidTotal).toFixed(2)));
    await connection.execute(
      `UPDATE advance_payment_accounts
       SET paid_total = ?
       WHERE company_id = ? AND advance_invoice_number = ?`,
      [paidTotal.toFixed(2), companyId, advanceInvoiceNumber],
    );
    await connection.commit();
    return {
      payment: {
        id: paymentId,
        requestId,
        companyId,
        advanceInvoiceNumber,
        paymentDate,
        amount,
        taxDocumentNumber: input.taxDocumentNumber || null,
        recordedAt: new Date().toISOString(),
        metadata: input.metadata || {},
      },
      paidTotal,
      remainingAmount,
      isPaid: remainingAmount <= 0.001,
      duplicate: false,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function saveQuotation(input, createdBy, assignedNumber = null) {
  if (!input || typeof input !== "object") throw new DocumentStoreError("Chýbajú údaje ponuky.");
  if (!input.companyId || !input.clientId) {
    throw new DocumentStoreError("Ponuka musí mať vybranú firmu aj klienta.");
  }
  if (!input.companySnapshot || !input.clientSnapshot) {
    throw new DocumentStoreError("Chýba snímka firmy alebo klienta.");
  }

  const companyId = String(input.companyId);
  const clientId = String(input.clientId);
  const issueDate = asDate(input.issueDate, "vystavenia", true);
  const requestedAccountingYear = normalizeAccountingYear(
    input.accountingYear,
    issueDate.slice(0, 4),
  );
  const deliveryDate = asDate(input.deliveryDate, "dodania");
  const validUntil = asDate(input.validUntil, "platnosti");
  let originalItems = input.items?.item || [];
  if (!Array.isArray(originalItems)) originalItems = [originalItems];
  const items = normalizeItems(input.items);
  const summary = input.summary || {};
  const amounts = {
    subtotal: numberFromSummary(summary, "subtotal"),
    discountTotal: numberFromSummary(summary, "discountTotal"),
    vatTotal: numberFromSummary(summary, "vatTotal"),
    grandTotal: numberFromSummary(summary, "grandTotal"),
  };

  const pool = getPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    let existing = null;
    if (input.documentNumber) {
      existing = await findRow(connection, input.documentNumber, true);
      if (!existing) throw new DocumentStoreError("Ponuka sa nenašla.", 404);
      if (String(existing.company_id) !== companyId) {
        throw new DocumentStoreError("Dodávateľa nie je možné zmeniť po uložení.", 403);
      }
      if (existing.is_locked) throw new DocumentStoreError("Dokument je zamknutý.", 403);
    }

    const now = new Date().toISOString();
    const documentId = existing?.id || crypto.randomUUID();
    const existingNumber = String(existing?.document_number || "");
    const existingNumberIsDraft = existingNumber.startsWith("CP-DRAFT-");
    const documentNumber = existingNumberIsDraft
      ? assignedNumber || existingNumber
      : existingNumber || assignedNumber || `CP-DRAFT-${documentId.slice(0, 8).toUpperCase()}`;
    const oldPayload = existing ? parseJson(existing.metadata) : {};
    const accountingYear = existing && !existingNumberIsDraft
      ? normalizeAccountingYear(
        existing.accounting_year || oldPayload.accountingYear,
        issueDate.slice(0, 4),
      )
      : requestedAccountingYear;
    if (existing && documentNumber !== existingNumber) {
      const [duplicateRows] = await connection.execute(
        `SELECT id FROM documents
         WHERE company_id = ? AND document_number = ? AND id <> ?
         LIMIT 1
         FOR UPDATE`,
        [companyId, documentNumber, documentId],
      );
      if (duplicateRows.length > 0) {
        throw new DocumentStoreError("Číslo cenovej ponuky už používa iný doklad.", 409);
      }
    }
    const emailSentAt = existing?.email_sent_at || null;
    const xmlDeliveryStatus = existing?.xml_delivery_status || null;
    const xmlDeliveryRecipient = existing?.xml_delivery_recipient || null;
    const xmlSentAt = existing?.xml_sent_at || null;
    const paidAt = existing?.paid_at || null;
    const remoteChangesPending = input.remoteChangesPending
      ?? Boolean(existing?.remote_changes_pending);
    const remoteTaxDocumentMayExist = input.remoteTaxDocumentMayExist
      ?? Boolean(existing?.remote_tax_document_may_exist);
    const currency = input.currency || existing?.currency || "EUR";
    const doc = {
      ...oldPayload,
      ...input,
      number: documentNumber,
      docType: "CP",
      type: "Cenová ponuka",
      date: now,
      issueDate,
      accountingYear,
      deliveryDate,
      validUntil,
      companyId,
      clientId,
      items: { item: items.map(({ position, unitPrice, lineTotal, metadata }, index) => ({
        ...originalItems[index],
        code: items[index].code,
        description: items[index].description,
        quantity: items[index].quantity,
        unit: items[index].unit,
        price: unitPrice,
        total: originalItems[index].total || `${lineTotal.toFixed(2)} €`,
        ...metadata,
      })) },
      summary,
      remoteId: existing?.remote_id || oldPayload.remoteId || null,
      remoteNumber: existing?.remote_number || oldPayload.remoteNumber || null,
      remoteStatus: input.remoteStatus || existing?.remote_status || "CREATED",
      remoteChangesPending,
      remoteTaxDocumentMayExist,
      emailSentAt,
      xmlDeliveryStatus,
      xmlDeliveryRecipient,
      xmlSentAt,
      paidAt,
      currency,
      isLocked: Boolean(existing?.is_locked),
      isPaid: Boolean(existing?.is_paid),
      createdBy: existing?.created_by || createdBy || "Neznámy",
    };
    const serialized = JSON.stringify(documentDataStore.buildDocumentMetadata(doc));

    if (existing) {
      await connection.execute(
        `UPDATE documents
         SET client_id = ?, document_number = ?, remote_status = ?, issue_date = ?, accounting_year = ?, delivery_date = ?,
             valid_until = ?, subtotal = ?, discount_total = ?, vat_total = ?,
             grand_total = ?, currency = ?, metadata = ?, remote_changes_pending = ?,
             remote_tax_document_may_exist = ?, email_sent_at = ?,
             xml_delivery_status = ?, xml_delivery_recipient = ?, xml_sent_at = ?,
             paid_at = ?
         WHERE id = ?`,
        [
          clientId,
          documentNumber,
          doc.remoteStatus,
          issueDate,
          Number(accountingYear),
          deliveryDate,
          validUntil,
          amounts.subtotal,
          amounts.discountTotal,
          amounts.vatTotal,
          amounts.grandTotal,
          currency,
          serialized,
          remoteChangesPending,
          remoteTaxDocumentMayExist,
          sqlTimestamp(emailSentAt),
          xmlDeliveryStatus,
          xmlDeliveryRecipient,
          sqlTimestamp(xmlSentAt),
          sqlTimestamp(paidAt),
          documentId,
        ],
      );
      await connection.execute("DELETE FROM document_items WHERE document_id = ?", [documentId]);
    } else {
      await connection.execute(
        `INSERT INTO documents (
          id, doc_type, company_id, client_id, document_number, remote_status,
          issue_date, accounting_year, delivery_date, valid_until, subtotal, discount_total,
          vat_total, grand_total, currency, metadata, created_by,
          remote_changes_pending, remote_tax_document_may_exist, email_sent_at,
          xml_delivery_status, xml_delivery_recipient, xml_sent_at, paid_at
        ) VALUES (?, 'CP', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          documentId,
          companyId,
          clientId,
          documentNumber,
          doc.remoteStatus,
          issueDate,
          Number(accountingYear),
          deliveryDate,
          validUntil,
          amounts.subtotal,
          amounts.discountTotal,
          amounts.vatTotal,
          amounts.grandTotal,
          currency,
          serialized,
          doc.createdBy,
          remoteChangesPending,
          remoteTaxDocumentMayExist,
          sqlTimestamp(emailSentAt),
          xmlDeliveryStatus,
          xmlDeliveryRecipient,
          sqlTimestamp(xmlSentAt),
          sqlTimestamp(paidAt),
        ],
      );
    }

    await documentDataStore.saveDocumentSnapshots(
      connection,
      documentId,
      input.companySnapshot,
      input.clientSnapshot,
    );

    for (const item of items) {
      await connection.execute(
        `INSERT INTO document_items (
          document_id, position, code, description, quantity, unit, unit_price,
          discount_percent, vat_rate, line_total, is_grouped
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          documentId,
          item.position,
          item.code,
          item.description,
          item.quantity,
          item.unit,
          item.unitPrice,
          item.discount,
          item.vatRate,
          item.lineTotal,
          item.metadata.isGrouped,
        ],
      );
      if (item.metadata.isGrouped) {
        await documentDataStore.saveGroupedComponents(
          connection,
          documentId,
          item.position,
          item.metadata.originalItems,
        );
      }
    }

    await connection.commit();
    return {
      documentNumber: makeRouteId(companyId, documentNumber),
      updated: Boolean(existing),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateRemoteInfo(routeId, remoteId, remoteNumber) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const row = await findRow(connection, routeId, true);
    if (!row) throw new DocumentStoreError("Ponuka sa nenašla.", 404);
    await connection.execute(
      `UPDATE documents
       SET remote_id = ?, remote_number = ?, remote_changes_pending = FALSE
       WHERE id = ?`,
      [remoteId, remoteNumber, row.id],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateRemoteStatus(routeId, remoteStatus, options = {}) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const row = await findRow(connection, routeId, true);
    if (!row) throw new DocumentStoreError("Ponuka sa nenašla.", 404);
    const isPaid = remoteStatus === "PAID";
    const paidAt = options.paidAt !== undefined ? sqlTimestamp(options.paidAt) : row.paid_at;
    const remoteChangesPending = options.remoteChangesPending !== undefined
      ? Boolean(options.remoteChangesPending)
      : Boolean(row.remote_changes_pending);
    const remoteTaxDocumentMayExist = options.remoteTaxDocumentMayExist !== undefined
      ? Boolean(options.remoteTaxDocumentMayExist)
      : Boolean(row.remote_tax_document_may_exist);
    const emailSentAt = options.clearEmailSentAt ? null : row.email_sent_at;
    await connection.execute(
      `UPDATE documents
       SET remote_status = ?, is_paid = ?, paid_at = ?,
           remote_changes_pending = ?, email_sent_at = ?,
           remote_tax_document_may_exist = ?
       WHERE id = ?`,
      [
        remoteStatus,
        isPaid,
        paidAt,
        remoteChangesPending,
        emailSentAt,
        remoteTaxDocumentMayExist,
        row.id,
      ],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function setLocked(routeId, locked) {
  if (typeof locked !== "boolean") {
    throw new DocumentStoreError("Neplatná hodnota zámku dokumentu.");
  }

  const connection = await getPool().getConnection();
  try {
    const row = await findRow(connection, routeId);
    if (!row) return false;
    await connection.execute(
      "UPDATE documents SET is_locked = ? WHERE id = ?",
      [Boolean(locked), row.id],
    );
    return true;
  } finally {
    connection.release();
  }
}

async function deleteUnissued(routeId, remoteDeleteConfirmed = false) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const row = await findRow(connection, routeId, true);
    if (!row) {
      await connection.rollback();
      return false;
    }
    if (row.is_locked) throw new DocumentStoreError("Dokument je zamknutý.", 403);
    if (row.remote_id && !remoteDeleteConfirmed) {
      throw new DocumentStoreError("Ponuka je už v Fakturuj.si; odstráňte ju tam, aby sa nestratila väzba.", 409);
    }
    await connection.execute("DELETE FROM document_items WHERE document_id = ?", [row.id]);
    await connection.execute("DELETE FROM documents WHERE id = ?", [row.id]);
    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteAllDocuments(companyId) {
  if (typeof companyId !== "string" || !companyId.trim()) {
    throw new DocumentStoreError("Vyberte firmu, ktorej dokumenty chcete vymazať.");
  }

  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const [links] = await connection.execute(
      `DELETE FROM document_links
       WHERE source_document_id IN (SELECT id FROM documents WHERE company_id = ?)
          OR target_document_id IN (SELECT id FROM documents WHERE company_id = ?)`,
      [companyId, companyId],
    );
    const [outbox] = await connection.execute(
      "DELETE FROM sync_outbox WHERE document_id IN (SELECT id FROM documents WHERE company_id = ?)",
      [companyId],
    );
    const [items] = await connection.execute(
      "DELETE FROM document_items WHERE document_id IN (SELECT id FROM documents WHERE company_id = ?)",
      [companyId],
    );
    const [payments] = await connection.execute(
      "DELETE FROM advance_payments WHERE company_id = ?",
      [companyId],
    );
    const [paymentAccounts] = await connection.execute(
      "DELETE FROM advance_payment_accounts WHERE company_id = ?",
      [companyId],
    );
    const [documents] = await connection.execute("DELETE FROM documents WHERE company_id = ?", [companyId]);
    const [counters] = await connection.execute(
      "DELETE FROM number_counters WHERE company_id = ?",
      [companyId],
    );
    await connection.commit();
    return {
      links: links.affectedRows,
      outbox: outbox.affectedRows,
      items: items.affectedRows,
      payments: payments.affectedRows,
      paymentAccounts: paymentAccounts.affectedRows,
      documents: documents.affectedRows,
      counters: counters.affectedRows,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function migrateLegacyDocumentData() {
  const connection = await getPool().getConnection();
  try {
    await documentDataStore.migrateLegacyDocumentData(connection);
  } finally {
    connection.release();
  }
}

async function setEmailSentAt(routeId, sentAt) {
  const connection = await getPool().getConnection();
  try {
    const row = await findRow(connection, routeId);
    if (!row) return false;
    await connection.execute(
      "UPDATE documents SET email_sent_at = ? WHERE id = ?",
      [sqlTimestamp(sentAt), row.id],
    );
    return true;
  } finally {
    connection.release();
  }
}

async function setEmailDelivery(routeId, delivery) {
  const connection = await getPool().getConnection();
  try {
    const row = await findRow(connection, routeId);
    if (!row) return false;
    const updates = ["email_sent_at = COALESCE(email_sent_at, ?)"];
    const values = [sqlTimestamp(delivery.emailSentAt)];
    for (const [field, column, transform] of [
      ["xmlDeliveryStatus", "xml_delivery_status", (value) => value || null],
      ["xmlDeliveryRecipient", "xml_delivery_recipient", (value) => value || null],
      ["xmlSentAt", "xml_sent_at", sqlTimestamp],
    ]) {
      if (!Object.prototype.hasOwnProperty.call(delivery, field)) continue;
      updates.push(`${column} = ?`);
      values.push(transform(delivery[field]));
    }
    const metadataFields = [
      "customerDeliveryMethod",
      "peppolStatus",
      "peppolFsReportState",
      "peppolFsReportReason",
      "peppolFsReportCode",
      "peppolStatusReason",
      "peppolSentAt",
      "peppolDeliveredAt",
      "peppolFsReportedAt",
    ];
    const metadata = parseJson(row.metadata);
    let metadataChanged = false;
    for (const field of metadataFields) {
      if (!Object.prototype.hasOwnProperty.call(delivery, field)) continue;
      metadata[field] = delivery[field] ?? null;
      metadataChanged = true;
    }
    if (metadataChanged) {
      updates.push("metadata = ?");
      values.push(JSON.stringify(metadata));
    }
    await connection.execute(
      `UPDATE documents SET ${updates.join(", ")} WHERE id = ?`,
      [...values, row.id],
    );
    return true;
  } finally {
    connection.release();
  }
}

async function setPeppolDelivery(routeId, delivery) {
  const connection = await getPool().getConnection();
  try {
    const row = await findRow(connection, routeId);
    if (!row) return false;
    const metadata = parseJson(row.metadata);
    for (const field of [
      "peppolStatus",
      "peppolFsReportState",
      "peppolFsReportReason",
      "peppolFsReportCode",
      "peppolStatusReason",
      "peppolSentAt",
      "peppolDeliveredAt",
      "peppolFsReportedAt",
    ]) {
      if (Object.prototype.hasOwnProperty.call(delivery, field)) {
        metadata[field] = delivery[field] ?? null;
      }
    }
    await connection.execute(
      "UPDATE documents SET metadata = ? WHERE id = ?",
      [JSON.stringify(metadata), row.id],
    );
    return true;
  } finally {
    connection.release();
  }
}

module.exports = {
  DocumentStoreError,
  assignAdvancePaymentTaxDocument,
  deleteUnissued,
  deleteAllDocuments,
  getAdvancePaymentByRequestId,
  getAdvanceInvoiceAmounts,
  getAdvanceInvoiceTotal,
  getAdvancePaymentSummary,
  getCompanyDocumentNumbers,
  getByRouteId,
  listYears,
  listRemoteDocuments,
  listAdvancePayments,
  listAdvancePaymentSummaries,
  list,
  migrateLegacyDocumentData,
  recordAdvancePayment,
  saveQuotation,
  setEmailDelivery,
  setPeppolDelivery,
  setEmailSentAt,
  setLocked,
  updateRemoteInfo,
  updateRemoteStatus,
};
