const {
  ensureMediaAssetsTable,
  loadImageDataUri,
  storeImageDataUri,
} = require("./mediaAssetStore");

const DOCUMENT_COMPANY_FIELDS = {
  name: "name",
  ico: "ico",
  dic: "dic",
  icDph: "ic_dph",
  vatPayerType: "vat_payer_type",
  vatTaxPeriod: "vat_tax_period",
  address: "address",
  city: "city",
  zip: "zip",
  country: "country",
  countryCode: "country_code",
  contactPerson: "contact_person",
  contactEmail: "contact_email",
  contactPhone: "contact_phone",
  iban: "iban",
  bankConnection: "bank_connection",
  dphNote: "dph_note",
  registerNote: "register_note",
  dphNoteBottom: "dph_note_bottom",
  finalRecipientName: "final_recipient_name",
  finalRecipientAddress: "final_recipient_address",
  finalRecipientCity: "final_recipient_city",
  finalRecipientZip: "final_recipient_zip",
};

const DOCUMENT_CLIENT_FIELDS = {
  name: "name",
  ico: "ico",
  dic: "dic",
  icDph: "ic_dph",
  address: "address",
  city: "city",
  zip: "zip",
  country: "country",
  countryCode: "country_code",
  email: "email",
  phone: "phone",
  iban: "iban",
  swift: "swift",
  defaultNote: "default_note",
  finalName: "final_name",
  finalAddress: "final_address",
  finalCity: "final_city",
  finalZip: "final_zip",
};

const SNAPSHOT_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS document_company_snapshots (
    document_id CHAR(36) NOT NULL PRIMARY KEY,
    name VARCHAR(255) NOT NULL DEFAULT '',
    ico VARCHAR(32) NULL,
    dic VARCHAR(32) NULL,
    ic_dph VARCHAR(32) NULL,
    vat_payer_type VARCHAR(32) NULL,
    vat_tax_period VARCHAR(32) NULL,
    address VARCHAR(512) NULL,
    city VARCHAR(255) NULL,
    zip VARCHAR(32) NULL,
    country VARCHAR(100) NULL,
    country_code VARCHAR(10) NULL,
    contact_person VARCHAR(255) NULL,
    contact_email VARCHAR(320) NULL,
    contact_phone VARCHAR(64) NULL,
    iban VARCHAR(64) NULL,
    bank_connection VARCHAR(255) NULL,
    dph_note TEXT NULL,
    register_note TEXT NULL,
    dph_note_bottom TEXT NULL,
    final_recipient_name VARCHAR(255) NULL,
    final_recipient_address VARCHAR(512) NULL,
    final_recipient_city VARCHAR(255) NULL,
    final_recipient_zip VARCHAR(32) NULL,
    logo_asset_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    CONSTRAINT fk_document_company_snapshot_document
      FOREIGN KEY (document_id) REFERENCES documents (id)
      ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT fk_document_company_snapshot_logo
      FOREIGN KEY (logo_asset_hash) REFERENCES media_assets (asset_hash)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS document_client_snapshots (
    document_id CHAR(36) NOT NULL PRIMARY KEY,
    name VARCHAR(255) NOT NULL DEFAULT '',
    ico VARCHAR(32) NULL,
    dic VARCHAR(32) NULL,
    ic_dph VARCHAR(32) NULL,
    address VARCHAR(512) NULL,
    city VARCHAR(255) NULL,
    zip VARCHAR(32) NULL,
    country VARCHAR(100) NULL,
    country_code VARCHAR(10) NULL,
    email VARCHAR(320) NULL,
    phone VARCHAR(64) NULL,
    iban VARCHAR(64) NULL,
    swift VARCHAR(32) NULL,
    default_note TEXT NULL,
    final_name VARCHAR(255) NULL,
    final_address VARCHAR(512) NULL,
    final_city VARCHAR(255) NULL,
    final_zip VARCHAR(32) NULL,
    CONSTRAINT fk_document_client_snapshot_document
      FOREIGN KEY (document_id) REFERENCES documents (id)
      ON UPDATE CASCADE ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS document_item_components (
    document_id CHAR(36) NOT NULL,
    parent_position INT UNSIGNED NOT NULL,
    component_position INT UNSIGNED NOT NULL,
    code VARCHAR(100) NULL,
    description TEXT NOT NULL,
    quantity DECIMAL(15, 4) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'ks',
    unit_price DECIMAL(15, 6) NOT NULL,
    discount_percent DECIMAL(7, 4) NOT NULL DEFAULT 0,
    vat_rate DECIMAL(7, 4) NOT NULL DEFAULT 0,
    line_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
    display_total VARCHAR(80) NULL,
    PRIMARY KEY (document_id, parent_position, component_position),
    CONSTRAINT fk_document_item_component_parent
      FOREIGN KEY (document_id, parent_position)
      REFERENCES document_items (document_id, position)
      ON UPDATE CASCADE ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const DOCUMENT_METADATA_FIELDS = new Set([
  "id",
  "number",
  "displayNumber",
  "docType",
  "type",
  "companyId",
  "clientId",
  "createdBy",
  "date",
  "issueDate",
  "accountingYear",
  "deliveryDate",
  "validUntil",
  "currency",
  "remoteId",
  "remoteNumber",
  "remoteStatus",
  "remoteChangesPending",
  "remoteTaxDocumentMayExist",
  "isLocked",
  "isPaid",
  "paidAt",
  "emailSentAt",
  "xmlDeliveryStatus",
  "xmlDeliveryRecipient",
  "xmlSentAt",
  "companySnapshot",
  "clientSnapshot",
  "items",
  "summary",
]);

const DOCUMENT_SUMMARY_FIELDS = new Set([
  "subtotal",
  "discountTotal",
  "vatTotal",
  "grandTotal",
]);

function parseJson(value) {
  if (typeof value !== "string") return value || {};
  return value ? JSON.parse(value) : {};
}

function parseComponentAmount(value, fallback) {
  const normalized = String(value ?? "").replace(/\s/g, "").replace(/[^\d,.-]/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  const numeric = lastComma >= 0 && lastDot >= 0
    ? lastComma > lastDot
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "")
    : lastComma >= 0 ? normalized.replace(",", ".") : normalized;
  const parsed = Number(numeric);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseGroupedItems(value) {
  let items = value;
  for (let attempt = 0; attempt < 3 && typeof items === "string"; attempt++) {
    items = JSON.parse(items);
  }
  if (items && typeof items === "object" && !Array.isArray(items) && items.item !== undefined) {
    items = items.item;
  }
  if (items == null) return [];
  return Array.isArray(items) ? items : [items];
}

function buildDocumentMetadata(document) {
  const metadata = {};
  for (const [key, value] of Object.entries(document || {})) {
    if (!DOCUMENT_METADATA_FIELDS.has(key) && value !== undefined) metadata[key] = value;
  }
  const summaryExtras = Object.fromEntries(
    Object.entries(document?.summary || {})
      .filter(([key, value]) => !DOCUMENT_SUMMARY_FIELDS.has(key) && value !== undefined),
  );
  if (Object.keys(summaryExtras).length > 0) metadata.summary = summaryExtras;
  return metadata;
}

function parseBoolean(value) {
  return value === true || value === 1 || value === "1" || value === "true";
}

function makeSnapshotValues(snapshot, fieldMap) {
  return Object.entries(fieldMap).map(([field]) => snapshot?.[field] ?? null);
}

async function saveCompanySnapshot(connection, documentId, snapshot) {
  const logoAssetHash = await storeImageDataUri(
    connection,
    snapshot?.logoBase64 || null,
  );
  const fields = Object.keys(DOCUMENT_COMPANY_FIELDS);
  const columns = [
    "document_id",
    ...fields.map((field) => DOCUMENT_COMPANY_FIELDS[field]),
    "logo_asset_hash",
  ];
  const values = [
    String(documentId),
    ...makeSnapshotValues(snapshot, DOCUMENT_COMPANY_FIELDS),
    logoAssetHash,
  ];
  await connection.execute(
    `INSERT INTO document_company_snapshots (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE ${columns.slice(1).map((column) => `${column} = VALUES(${column})`).join(", ")}`,
    values,
  );
}

async function saveClientSnapshot(connection, documentId, snapshot) {
  const fields = Object.keys(DOCUMENT_CLIENT_FIELDS);
  const columns = ["document_id", ...fields.map((field) => DOCUMENT_CLIENT_FIELDS[field])];
  const values = [String(documentId), ...makeSnapshotValues(snapshot, DOCUMENT_CLIENT_FIELDS)];
  await connection.execute(
    `INSERT INTO document_client_snapshots (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE ${columns.slice(1).map((column) => `${column} = VALUES(${column})`).join(", ")}`,
    values,
  );
}

async function saveGroupedComponents(connection, documentId, parentPosition, items) {
  const components = parseGroupedItems(items);
  if (components.length === 0) {
    throw new Error("Zoskupená položka nemá uložené pôvodné položky.");
  }
  for (let index = 0; index < components.length; index++) {
    const item = components[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Pôvodná položka skupiny má neplatný formát.");
    }
    const quantity = Number(item.qty ?? item.quantity ?? 1);
    const unitPrice = Number(item.price ?? item.unitPrice ?? 0);
    const discount = Number(item.discount ?? 0);
    const vatRate = Number(item.vat ?? item.vatRate ?? 0);
    const displayTotal = item.total == null ? null : String(item.total);
    const lineTotal = parseComponentAmount(displayTotal, quantity * unitPrice * (1 - discount / 100));
    if (!Number.isFinite(quantity) || quantity <= 0
      || !Number.isFinite(unitPrice) || unitPrice < 0
      || !Number.isFinite(discount) || discount < 0 || discount > 100
      || !Number.isFinite(vatRate) || vatRate < 0) {
      throw new Error("Pôvodná položka skupiny obsahuje neplatné hodnoty.");
    }
    await connection.execute(
      `INSERT INTO document_item_components (
        document_id, parent_position, component_position, code, description,
        quantity, unit, unit_price, discount_percent, vat_rate, line_total, display_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(documentId),
        Number(parentPosition),
        index + 1,
        item.code ? String(item.code) : null,
        String(item.desc ?? item.description ?? ""),
        quantity,
        String(item.unit || "ks"),
        unitPrice,
        discount,
        vatRate,
        lineTotal,
        displayTotal,
      ],
    );
  }
}

function mapSnapshot(row, fieldMap, id) {
  if (!row) return null;
  const result = { id: String(id) };
  for (const [field, column] of Object.entries(fieldMap)) {
    if (row[column] !== null && row[column] !== undefined) result[field] = row[column];
  }
  return result;
}

function sqlTimestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Doklad obsahuje neplatný dátum v metadátach.");
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function formatAmount(value, currency) {
  const symbol = currency === "EUR" ? " €" : ` ${currency || "EUR"}`;
  return `${Number(value || 0).toFixed(2)}${symbol}`;
}

function toIsoString(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const timestamp = typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function mapItemRow(row, components, currency = "EUR") {
  const item = {
    code: row.code || "",
    description: row.description,
    quantity: Number(row.quantity),
    unit: row.unit,
    price: Number(row.unit_price),
    discount: Number(row.discount_percent),
    vat: Number(row.vat_rate),
    total: formatAmount(row.line_total, currency),
  };
  if (row.is_grouped) {
    item.isGrouped = true;
    item.originalItems = (components || []).map((component) => ({
      code: component.code || "",
      desc: component.description,
      qty: Number(component.quantity),
      unit: component.unit,
      price: Number(component.unit_price),
      discount: Number(component.discount_percent),
      vat: Number(component.vat_rate),
      total: component.display_total || formatAmount(component.line_total, currency),
    }));
  }
  return item;
}

async function loadDocumentRelations(connection, rows) {
  const documentIds = rows.map((row) => String(row.id));
  if (documentIds.length === 0) return new Map();
  const placeholders = documentIds.map(() => "?").join(", ");
  const [[companyRows], [clientRows], [itemRows], [componentRows]] = await Promise.all([
    connection.execute(
      `SELECT * FROM document_company_snapshots WHERE document_id IN (${placeholders})`,
      documentIds,
    ),
    connection.execute(
      `SELECT * FROM document_client_snapshots WHERE document_id IN (${placeholders})`,
      documentIds,
    ),
    connection.execute(
      `SELECT * FROM document_items WHERE document_id IN (${placeholders}) ORDER BY document_id, position`,
      documentIds,
    ),
    connection.execute(
      `SELECT * FROM document_item_components
       WHERE document_id IN (${placeholders})
       ORDER BY document_id, parent_position, component_position`,
      documentIds,
    ),
  ]);
  const companyByDocument = new Map(companyRows.map((row) => [String(row.document_id), row]));
  const clientByDocument = new Map(clientRows.map((row) => [String(row.document_id), row]));
  const itemsByDocument = new Map();
  for (const row of itemRows) {
    const documentId = String(row.document_id);
    if (!itemsByDocument.has(documentId)) itemsByDocument.set(documentId, []);
    itemsByDocument.get(documentId).push(row);
  }
  const componentsByItem = new Map();
  for (const row of componentRows) {
    const key = `${row.document_id}:${row.parent_position}`;
    if (!componentsByItem.has(key)) componentsByItem.set(key, []);
    componentsByItem.get(key).push(row);
  }

  const assetHashes = [...new Set(companyRows
    .map((row) => row.logo_asset_hash)
    .filter(Boolean)
    .map(String))];
  const logoByHash = new Map();
  if (assetHashes.length > 0) {
    const assetPlaceholders = assetHashes.map(() => "?").join(", ");
    const [assets] = await connection.execute(
      `SELECT asset_hash, mime_type, content FROM media_assets
       WHERE asset_hash IN (${assetPlaceholders})`,
      assetHashes,
    );
    for (const asset of assets) {
      logoByHash.set(String(asset.asset_hash),
        `data:${asset.mime_type};base64,${Buffer.from(asset.content).toString("base64")}`);
    }
    for (const assetHash of assetHashes) {
      if (!logoByHash.has(assetHash)) throw new Error(`Chýba uložený obrázok ${assetHash}.`);
    }
  }

  const result = new Map();
  const currencyByDocument = new Map(rows.map((row) => [
    String(row.id),
    row.currency || "EUR",
  ]));
  for (const row of rows) {
    const documentId = String(row.id);
    const companySnapshot = mapSnapshot(
      companyByDocument.get(documentId),
      DOCUMENT_COMPANY_FIELDS,
      row.company_id,
    );
    const companyRow = companyByDocument.get(documentId);
    if (companySnapshot && companyRow?.logo_asset_hash) {
      companySnapshot.logoBase64 = logoByHash.get(String(companyRow.logo_asset_hash));
    }
    const clientSnapshot = mapSnapshot(
      clientByDocument.get(documentId),
      DOCUMENT_CLIENT_FIELDS,
      row.client_id,
    );
    const items = (itemsByDocument.get(documentId) || []).map((itemRow) =>
      mapItemRow(
        itemRow,
        componentsByItem.get(`${documentId}:${itemRow.position}`),
        currencyByDocument.get(documentId),
      ));
    result.set(documentId, { companySnapshot, clientSnapshot, items });
  }
  return result;
}

async function migrateLegacyDocumentData(connection) {
  await ensureMediaAssetsTable(connection);
  await connection.query(`CREATE TABLE IF NOT EXISTS app_data_migrations (
    migration_key VARCHAR(191) NOT NULL PRIMARY KEY,
    completed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  for (const statement of SNAPSHOT_TABLES_SQL) await connection.query(statement);
  const companySnapshotColumns = await getTableColumns(connection, "document_company_snapshots");
  const companySnapshotColumnDefinitions = {
    contact_person: "VARCHAR(255) NULL",
    contact_email: "VARCHAR(320) NULL",
    contact_phone: "VARCHAR(64) NULL",
  };
  for (const [column, definition] of Object.entries(companySnapshotColumnDefinitions)) {
    if (!companySnapshotColumns.has(column)) {
      await connection.query(
        `ALTER TABLE document_company_snapshots ADD COLUMN ${column} ${definition}`,
      );
    }
  }

  const documentColumns = await getTableColumns(connection, "documents");
  if (!documentColumns.size) throw new Error("Tabuľka documents neexistuje.");
  const documentColumnDefinitions = {
    accounting_year: "SMALLINT UNSIGNED NULL",
    email_sent_at: "DATETIME NULL",
    xml_delivery_status: "VARCHAR(16) NULL",
    xml_delivery_recipient: "TEXT NULL",
    xml_sent_at: "DATETIME NULL",
    remote_changes_pending: "BOOLEAN NOT NULL DEFAULT FALSE",
    remote_tax_document_may_exist: "BOOLEAN NOT NULL DEFAULT FALSE",
    paid_at: "DATETIME NULL",
  };
  for (const [column, definition] of Object.entries(documentColumnDefinitions)) {
    if (!documentColumns.has(column)) {
      await connection.query(`ALTER TABLE documents ADD COLUMN ${column} ${definition}`);
    }
  }
  await connection.query(
    "UPDATE documents SET accounting_year = YEAR(issue_date) WHERE accounting_year IS NULL",
  );
  const [accountingYearIndexes] = await connection.query(
    "SHOW INDEX FROM documents WHERE Key_name = 'idx_documents_accounting_year'",
  );
  if (accountingYearIndexes.length === 0) {
    await connection.query("ALTER TABLE documents ADD INDEX idx_documents_accounting_year (accounting_year)");
  }
  let itemColumns = await getTableColumns(connection, "document_items");
  if (!itemColumns.size) throw new Error("Tabuľka document_items neexistuje.");
  if (!itemColumns.has("is_grouped")) {
    await connection.query(
      "ALTER TABLE document_items ADD COLUMN is_grouped BOOLEAN NOT NULL DEFAULT FALSE",
    );
  }
  itemColumns = await getTableColumns(connection, "document_items");

  const [migrationRows] = await connection.execute(
    "SELECT migration_key FROM app_data_migrations WHERE migration_key = ?",
    ["normalized_document_snapshots_v1"],
  );
  if (migrationRows.length > 0) return;

  const hasLegacySnapshots = documentColumns.has("company_snapshot")
    && documentColumns.has("client_snapshot");
  if (!hasLegacySnapshots) {
    await connection.execute(
      "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
      ["normalized_document_snapshots_v1"],
    );
    return;
  }

  const [documents] = await connection.execute(
    "SELECT * FROM documents ORDER BY id",
  );
  const itemMetadataColumn = itemColumns.has("metadata");
  const [items] = await connection.execute(
    `SELECT * FROM document_items${itemMetadataColumn ? "" : ""} ORDER BY document_id, position`,
  );
  const metadataByDocument = new Map();
  for (const row of documents) metadataByDocument.set(String(row.id), parseJson(row.metadata));
  await connection.beginTransaction();
  try {
    for (const row of documents) {
      const documentId = String(row.id);
      const metadata = metadataByDocument.get(documentId) || {};
      const companySnapshot = parseJson(row.company_snapshot);
      const clientSnapshot = parseJson(row.client_snapshot);
      await saveCompanySnapshot(connection, documentId, companySnapshot);
      await saveClientSnapshot(connection, documentId, clientSnapshot);
      const extras = buildDocumentMetadata(metadata);
      await connection.execute(
        `UPDATE documents
         SET metadata = ?, email_sent_at = ?, xml_delivery_status = ?,
             xml_delivery_recipient = ?, xml_sent_at = ?, remote_changes_pending = ?,
             remote_tax_document_may_exist = ?, paid_at = ?
         WHERE id = ?`,
        [
          JSON.stringify(extras),
          sqlTimestamp(metadata.emailSentAt),
          metadata.xmlDeliveryStatus || null,
          metadata.xmlDeliveryRecipient || null,
          sqlTimestamp(metadata.xmlSentAt),
          parseBoolean(metadata.remoteChangesPending),
          parseBoolean(metadata.remoteTaxDocumentMayExist),
          sqlTimestamp(metadata.paidAt),
          documentId,
        ],
      );
    }

    for (const row of items) {
      const itemMetadata = itemMetadataColumn ? parseJson(row.metadata) : {};
      const originalItems = itemMetadata.originalItems;
      const isGrouped = Boolean(itemMetadata.isGrouped || originalItems);
      await connection.execute(
        "UPDATE document_items SET is_grouped = ? WHERE id = ?",
        [isGrouped, row.id],
      );
      await connection.execute(
        "DELETE FROM document_item_components WHERE document_id = ? AND parent_position = ?",
        [String(row.document_id), Number(row.position)],
      );
      if (isGrouped) {
        await saveGroupedComponents(
          connection,
          row.document_id,
          row.position,
          originalItems,
        );
      }
    }

    const [[documentCount], [companySnapshotCount], [clientSnapshotCount]] = await Promise.all([
      connection.execute("SELECT COUNT(*) AS count FROM documents"),
      connection.execute("SELECT COUNT(*) AS count FROM document_company_snapshots"),
      connection.execute("SELECT COUNT(*) AS count FROM document_client_snapshots"),
    ]);
    if (Number(documentCount[0].count) !== Number(companySnapshotCount[0].count)
      || Number(documentCount[0].count) !== Number(clientSnapshotCount[0].count)) {
      throw new Error("Nie všetky snímky dokladov sa podarilo normalizovať.");
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }

  if (documentColumns.has("company_snapshot")) {
    await connection.query("ALTER TABLE documents DROP COLUMN company_snapshot");
  }
  if (documentColumns.has("client_snapshot")) {
    await connection.query("ALTER TABLE documents DROP COLUMN client_snapshot");
  }
  if (itemMetadataColumn) {
    await connection.query("ALTER TABLE document_items DROP COLUMN metadata");
  }
  await connection.execute(
    "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
    ["normalized_document_snapshots_v1"],
  );
}

async function getTableColumns(connection, tableName) {
  const [rows] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName],
  );
  return new Set(rows.map((row) => row.COLUMN_NAME));
}

async function saveDocumentSnapshots(connection, documentId, companySnapshot, clientSnapshot) {
  await saveCompanySnapshot(connection, documentId, companySnapshot);
  await saveClientSnapshot(connection, documentId, clientSnapshot);
}

module.exports = {
  buildDocumentMetadata,
  ensureMediaAssetsTable,
  loadDocumentRelations,
  mapItemRow,
  migrateLegacyDocumentData,
  parseGroupedItems,
  saveDocumentSnapshots,
  saveGroupedComponents,
  toIsoString,
};
