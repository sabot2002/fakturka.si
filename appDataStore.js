const fs = require("node:fs");
const path = require("node:path");
const { getPool } = require("./db");
const {
  ensureMediaAssetsTable,
  loadImageDataUri,
  parseImageDataUri,
  storeImageDataUri,
} = require("./mediaAssetStore");

const NORMALIZED_SETTINGS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const SETTINGS_ENTRIES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS app_settings_entries (
  setting_key VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const DATA_MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS app_data_migrations (
  migration_key VARCHAR(191) NOT NULL PRIMARY KEY,
  completed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const LEGACY_DATA_MIGRATION_KEY = "legacy_json_import_v1";
const LEGACY_SMTP_CREDENTIALS_MIGRATION_KEY = "legacy_smtp_credentials_v1";
const NORMALIZED_MASTER_DATA_MIGRATION_KEY = "normalized_master_data_v1";
const COMPANY_SCOPED_NUMBER_COUNTERS_MIGRATION_KEY = "company_scoped_number_counters_v1";

const STRUCTURED_TABLES = {
  companies: `CREATE TABLE companies_normalized_stage (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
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
    iban VARCHAR(64) NULL,
    bank_connection VARCHAR(255) NULL,
    dph_note TEXT NULL,
    register_note TEXT NULL,
    dph_note_bottom TEXT NULL,
    logo_asset_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    final_recipient_name VARCHAR(255) NULL,
    final_recipient_address VARCHAR(512) NULL,
    final_recipient_city VARCHAR(255) NULL,
    final_recipient_zip VARCHAR(32) NULL,
    metadata JSON NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_companies_name (name),
    KEY idx_companies_ico (ico),
    CONSTRAINT fk_companies_stage_logo_asset
      FOREIGN KEY (logo_asset_hash) REFERENCES media_assets (asset_hash)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  clients: `CREATE TABLE clients_normalized_stage (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    name VARCHAR(255) NOT NULL DEFAULT '',
    ico VARCHAR(32) NULL,
    dic VARCHAR(32) NULL,
    ic_dph VARCHAR(32) NULL,
    address VARCHAR(512) NULL,
    city VARCHAR(255) NULL,
    zip VARCHAR(32) NULL,
    country VARCHAR(100) NULL,
    email VARCHAR(320) NULL,
    phone VARCHAR(64) NULL,
    iban VARCHAR(64) NULL,
    swift VARCHAR(32) NULL,
    default_note TEXT NULL,
    internal_note TEXT NULL,
    final_name VARCHAR(255) NULL,
    final_address VARCHAR(512) NULL,
    final_city VARCHAR(255) NULL,
    final_zip VARCHAR(32) NULL,
    legacy_fakturuj_ids JSON NULL,
    metadata JSON NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_clients_name (name),
    KEY idx_clients_ico (ico),
    KEY idx_clients_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  clientRoles: `CREATE TABLE client_roles_stage (
    client_id VARCHAR(64) NOT NULL,
    role VARCHAR(32) NOT NULL,
    PRIMARY KEY (client_id, role),
    KEY idx_client_roles_role (role, client_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  clientCompanies: `CREATE TABLE client_company_access_stage (
    client_id VARCHAR(64) NOT NULL,
    company_id VARCHAR(64) NOT NULL,
    PRIMARY KEY (client_id, company_id),
    KEY idx_client_company_access_company (company_id, client_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  clientRemoteIds: `CREATE TABLE client_remote_ids_stage (
    client_id VARCHAR(64) NOT NULL,
    company_id VARCHAR(64) NOT NULL,
    remote_client_id VARCHAR(128) NULL,
    remote_data JSON NULL,
    PRIMARY KEY (client_id, company_id),
    KEY idx_client_remote_ids_remote (remote_client_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  catalogItems: `CREATE TABLE catalog_items_normalized_stage (
    company_id VARCHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    position INT UNSIGNED NOT NULL,
    code VARCHAR(100) NULL,
    name VARCHAR(512) NOT NULL DEFAULT '',
    description TEXT NULL,
    unit VARCHAR(32) NULL,
    stock DECIMAL(15, 4) NULL,
    min_stock DECIMAL(15, 4) NULL,
    color VARCHAR(32) NULL,
    local_changed BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSON NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (company_id, item_id),
    UNIQUE KEY uq_catalog_items_position (company_id, position),
    KEY idx_catalog_items_code (company_id, code),
    KEY idx_catalog_items_name (company_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  catalogPrices: `CREATE TABLE catalog_item_prices_stage (
    company_id VARCHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    currency CHAR(3) NOT NULL,
    unit_price DECIMAL(15, 6) NOT NULL DEFAULT 0,
    vat_rate DECIMAL(7, 4) NOT NULL DEFAULT 0,
    PRIMARY KEY (company_id, item_id, currency),
    CONSTRAINT fk_catalog_item_prices_stage_item
      FOREIGN KEY (company_id, item_id)
      REFERENCES catalog_items_normalized_stage (company_id, item_id)
      ON UPDATE CASCADE ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
};

const COMPANY_FIELDS = {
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

const CLIENT_FIELDS = {
  name: "name",
  ico: "ico",
  dic: "dic",
  icDph: "ic_dph",
  address: "address",
  city: "city",
  zip: "zip",
  country: "country",
  email: "email",
  phone: "phone",
  iban: "iban",
  swift: "swift",
  defaultNote: "default_note",
  internalNote: "internal_note",
  finalName: "final_name",
  finalAddress: "final_address",
  finalCity: "final_city",
  finalZip: "final_zip",
};

const CATALOG_ITEM_FIELDS = {
  "Kód": "code",
  "Názov *": "name",
  "Popis": "description",
  "Merná jednotka": "unit",
  "Množstvo na sklade": "stock",
  "Minimálna zásoba": "min_stock",
  "Farba": "color",
};

function parseDatabaseJson(value) {
  if (typeof value !== "string") return value;
  return value ? JSON.parse(value) : null;
}

function isEmptyLegacyUserLogo(row) {
  return row.setting_value_json === ""
    && String(row.setting_key).startsWith("/users/")
    && String(row.setting_key).endsWith("/customLogoBase64");
}

function isRawLegacyUserLogo(row) {
  return String(row.setting_key).startsWith("/users/")
    && String(row.setting_key).endsWith("/customLogoBase64")
    && String(row.setting_value_json).startsWith("data:image/");
}

function parseSettingsRow(row) {
  if (isEmptyLegacyUserLogo(row)) return [row.setting_key, ""];
  if (isRawLegacyUserLogo(row)) {
    try {
      parseImageDataUri(row.setting_value_json);
    } catch (error) {
      throw new Error(`Logo v nastavení ${row.setting_key} má neplatný formát.`, { cause: error });
    }
    return [row.setting_key, row.setting_value_json];
  }
  try {
    return [row.setting_key, JSON.parse(row.setting_value_json)];
  } catch (error) {
    throw new Error(`Nastavenie ${row.setting_key} má neplatnú JSON hodnotu.`, { cause: error });
  }
}

function currentSqlTimestamp() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function pickMetadata(record, knownFields) {
  const metadata = {};
  for (const [key, value] of Object.entries(record || {})) {
    if (!knownFields.has(key) && value !== undefined) metadata[key] = value;
  }
  return Object.keys(metadata).length ? metadata : null;
}

function restoreRecord(row, fields) {
  const record = parseDatabaseJson(row.metadata) || {};
  for (const [property, column] of Object.entries(fields)) {
    if (row[column] !== null && row[column] !== undefined) record[property] = row[column];
  }
  record.id = String(row.id);
  return record;
}

function getCompanyValues(company) {
  return Object.entries(COMPANY_FIELDS)
    .map(([field]) => company[field] ?? (field === "name" ? "" : null));
}

function getClientValues(client) {
  return Object.entries(CLIENT_FIELDS)
    .map(([field]) => client[field] ?? (field === "name" ? "" : null));
}

function getCatalogItemValues(item) {
  return Object.entries(CATALOG_ITEM_FIELDS)
    .map(([field]) => item[field] ?? (field === "Názov *" ? "" : null));
}

function partitionRemoteIds(remoteIds) {
  if (!remoteIds || typeof remoteIds !== "object" || Array.isArray(remoteIds)) {
    return { companyRemoteIds: [], legacyRemoteIds: null };
  }
  const entries = Object.entries(remoteIds);
  const companyRemoteIds = entries.filter(([, value]) =>
    value && typeof value === "object" && !Array.isArray(value));
  const legacyEntries = entries.filter(([, value]) =>
    !value || typeof value !== "object" || Array.isArray(value));
  return {
    companyRemoteIds,
    legacyRemoteIds: legacyEntries.length
      ? JSON.stringify(Object.fromEntries(legacyEntries))
      : null,
  };
}

async function tableExists(connection, tableName) {
  const [rows] = await connection.execute(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName],
  );
  return rows.length > 0;
}

async function insertNormalizedCompany(
  connection,
  company,
  createdAt,
  updatedAt,
  tableName = "companies_normalized_stage",
) {
  const fields = Object.keys(COMPANY_FIELDS);
  const columns = [
    "id",
    ...fields.map((field) => COMPANY_FIELDS[field]),
    "logo_asset_hash",
    "metadata",
    "created_at",
    "updated_at",
  ];
  const knownFields = new Set(["id", ...fields, "logoBase64", "logoAssetHash"]);
  const logoAssetHash = await storeImageDataUri(connection, company.logoBase64 || null);
  const values = [
    String(company.id),
    ...getCompanyValues(company),
    logoAssetHash,
    JSON.stringify(pickMetadata(company, knownFields)),
    createdAt || currentSqlTimestamp(),
    updatedAt || currentSqlTimestamp(),
  ];
  await connection.execute(
    `INSERT INTO ${tableName} (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
    values,
  );
}

async function insertNormalizedClient(
  connection,
  client,
  createdAt,
  updatedAt,
  tableNames = {
    clients: "clients_normalized_stage",
    roles: "client_roles_stage",
    companies: "client_company_access_stage",
    remoteIds: "client_remote_ids_stage",
  },
) {
  const fields = Object.keys(CLIENT_FIELDS);
  const knownFields = new Set([
    "id", ...fields, "roles", "allowedCompanies", "fakturujIds",
  ]);
  const columns = [
    "id",
    ...fields.map((field) => CLIENT_FIELDS[field]),
    "legacy_fakturuj_ids",
    "metadata",
    "created_at",
    "updated_at",
  ];
  const { companyRemoteIds: remoteEntries, legacyRemoteIds } = partitionRemoteIds(client.fakturujIds);
  const values = [
    String(client.id),
    ...getClientValues(client),
    legacyRemoteIds,
    JSON.stringify(pickMetadata(client, knownFields)),
    createdAt || currentSqlTimestamp(),
    updatedAt || currentSqlTimestamp(),
  ];
  await connection.execute(
    `INSERT INTO ${tableNames.clients} (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
    values,
  );

  const roles = Array.isArray(client.roles) ? client.roles : [];
  for (const role of new Set(roles.map((value) => String(value).trim()).filter(Boolean))) {
    await connection.execute(
      `INSERT INTO ${tableNames.roles} (client_id, role) VALUES (?, ?)`,
      [String(client.id), role],
    );
  }
  const allowedCompanies = Array.isArray(client.allowedCompanies) ? client.allowedCompanies : [];
  for (const companyId of new Set(allowedCompanies.map(String).filter(Boolean))) {
    await connection.execute(
      `INSERT INTO ${tableNames.companies} (client_id, company_id) VALUES (?, ?)`,
      [String(client.id), companyId],
    );
  }
  for (const [companyId, remoteData] of remoteEntries) {
    await connection.execute(
      `INSERT INTO ${tableNames.remoteIds} (client_id, company_id, remote_client_id, remote_data)
       VALUES (?, ?, ?, ?)`,
      [
        String(client.id),
        String(companyId),
        remoteData.client == null ? null : String(remoteData.client),
        JSON.stringify(remoteData),
      ],
    );
  }
}

function normalizeCatalogPrices(item) {
  const prices = item.Ceny && typeof item.Ceny === "object" && !Array.isArray(item.Ceny)
    ? item.Ceny
    : {};
  const entries = Object.entries(prices);
  if (entries.length > 0) return entries;
  if (item["Cena bez DPH *"] !== undefined || item["DPH %"] !== undefined) {
    return [["EUR", {
      price: item["Cena bez DPH *"] ?? 0,
      vatRate: item["DPH %"] ?? 0,
    }]];
  }
  return [];
}

async function insertNormalizedCatalogItem(
  connection,
  companyId,
  item,
  position,
  tableName = "catalog_items_normalized_stage",
  pricesTableName = "catalog_item_prices_stage",
) {
  const itemId = String(item._id || `${Date.now()}${position}`);
  const knownFields = new Set([
    ...Object.keys(CATALOG_ITEM_FIELDS),
    "_id",
    "localChanged",
    "Ceny",
    "Cena bez DPH *",
    "DPH %",
  ]);
  const columns = [
    "company_id", "item_id", "position",
    ...Object.values(CATALOG_ITEM_FIELDS),
    "local_changed", "metadata",
  ];
  const values = [
    String(companyId),
    itemId,
    position,
    ...getCatalogItemValues(item),
    item.localChanged === true || item.localChanged === "true",
    JSON.stringify(pickMetadata(item, knownFields)),
  ];
  await connection.execute(
    `INSERT INTO ${tableName} (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
    values,
  );

  for (const [currency, priceData] of normalizeCatalogPrices(item)) {
    const unitPrice = Number(priceData?.price ?? 0);
    const vatRate = Number(priceData?.vatRate ?? 0);
    if (!Number.isFinite(unitPrice) || !Number.isFinite(vatRate)) {
      throw new Error(`Položka cenníka ${itemId} obsahuje neplatnú cenu alebo sadzbu DPH.`);
    }
    await connection.execute(
      `INSERT INTO ${pricesTableName} (company_id, item_id, currency, unit_price, vat_rate)
       VALUES (?, ?, ?, ?, ?)`,
      [String(companyId), itemId, String(currency).slice(0, 3).toUpperCase(), unitPrice, vatRate],
    );
  }
}

async function insertCatalogItem(connection, companyId, item, position) {
  return insertNormalizedCatalogItem(
    connection,
    companyId,
    item,
    position,
    "catalog_items",
    "catalog_item_prices",
  );
}

async function normalizeLegacyMasterData(connection) {
  const tables = ["companies", "clients", "catalog_items"];
  const columns = await Promise.all(tables.map((table) => getTableColumns(connection, table)));
  if (columns.every((tableColumns) => !tableColumns.has("payload"))) return;
  if (columns.some((tableColumns) => !tableColumns.has("payload"))) {
    throw new Error("Databáza obsahuje čiastočne migrované tabuľky firiem, klientov alebo cenníka.");
  }

  for (const table of ["companies", "clients", "catalog_items"]) {
    if (await tableExists(connection, `${table}_legacy_backup`)) {
      throw new Error(
        `Migrácia ${table} je nejednoznačná: existuje tabuľka ${table}_legacy_backup.`,
      );
    }
  }

  for (const tableName of [
    "companies_normalized_stage",
    "clients_normalized_stage",
    "client_roles_stage",
    "client_company_access_stage",
    "client_remote_ids_stage",
    "catalog_items_normalized_stage",
    "catalog_item_prices_stage",
  ]) {
    await connection.query(`DROP TABLE IF EXISTS ${tableName}`);
  }
  for (const tableName of Object.values(STRUCTURED_TABLES)) {
    await connection.query(tableName);
  }

  const [companyRows] = await connection.execute(
    "SELECT id, payload, created_at, updated_at FROM companies ORDER BY id",
  );
  for (const row of companyRows) {
    const company = parseDatabaseJson(row.payload);
    if (!company || typeof company !== "object" || Array.isArray(company)) {
      throw new Error(`Firma ${row.id} obsahuje neplatné údaje; migrácia bola zastavená.`);
    }
    await insertNormalizedCompany(connection, { ...company, id: String(row.id) }, row.created_at, row.updated_at);
  }

  const [clientRows] = await connection.execute(
    "SELECT id, payload, created_at, updated_at FROM clients ORDER BY id",
  );
  for (const row of clientRows) {
    const client = parseDatabaseJson(row.payload);
    if (!client || typeof client !== "object" || Array.isArray(client)) {
      throw new Error(`Klient ${row.id} obsahuje neplatné údaje; migrácia bola zastavená.`);
    }
    await insertNormalizedClient(connection, { ...client, id: String(row.id) }, row.created_at, row.updated_at);
  }

  const [catalogRows] = await connection.execute(
    "SELECT company_id, item_id, position, payload FROM catalog_items ORDER BY company_id, position",
  );
  for (const row of catalogRows) {
    const item = parseDatabaseJson(row.payload);
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Položka ${row.item_id} obsahuje neplatné údaje; migrácia bola zastavená.`);
    }
    await insertNormalizedCatalogItem(
      connection,
      row.company_id,
      { ...item, _id: item._id || String(row.item_id) },
      Number(row.position),
    );
  }

  await connection.query(`RENAME TABLE
    companies TO companies_legacy_backup,
    companies_normalized_stage TO companies,
    clients TO clients_legacy_backup,
    clients_normalized_stage TO clients,
    client_roles_stage TO client_roles,
    client_company_access_stage TO client_company_access,
    client_remote_ids_stage TO client_remote_ids,
    catalog_items TO catalog_items_legacy_backup,
    catalog_items_normalized_stage TO catalog_items,
    catalog_item_prices_stage TO catalog_item_prices`);
  await connection.execute(
    "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
    [NORMALIZED_MASTER_DATA_MIGRATION_KEY],
  );
}

async function ensureCompanyLogoStorage(connection) {
  let columns = await getTableColumns(connection, "companies");
  if (!columns.size) throw new Error("Tabuľka companies neexistuje.");

  if (!columns.has("logo_asset_hash")) {
    await connection.query(
      "ALTER TABLE companies ADD COLUMN logo_asset_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL",
    );
    columns = await getTableColumns(connection, "companies");
  }

  if (columns.has("logo_base64")) {
    const [rows] = await connection.execute(
      "SELECT id, logo_base64, logo_asset_hash FROM companies",
    );
    for (const row of rows) {
      if (!row.logo_base64 || row.logo_asset_hash) continue;
      const assetHash = await storeImageDataUri(connection, row.logo_base64);
      if (!assetHash) continue;
      await connection.execute(
        "UPDATE companies SET logo_asset_hash = ? WHERE id = ?",
        [assetHash, String(row.id)],
      );
    }
    await connection.query("ALTER TABLE companies DROP COLUMN logo_base64");
  }

  const [constraints] = await connection.execute(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'companies'
       AND COLUMN_NAME = 'logo_asset_hash' AND REFERENCED_TABLE_NAME = 'media_assets'`,
  );
  if (constraints.length === 0) {
    await connection.query(
      `ALTER TABLE companies
       ADD CONSTRAINT fk_companies_logo_asset
       FOREIGN KEY (logo_asset_hash) REFERENCES media_assets (asset_hash)
       ON UPDATE CASCADE ON DELETE RESTRICT`,
    );
  }
}

async function getConnection() {
  return getPool().getConnection();
}

function parseJsonValue(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function assertSettingsObject(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("Nastavenia musia byť objekt.");
  }
}

function mergeLegacySmtpPasswords(settings, legacySettings) {
  let changed = false;
  for (const [companyId, legacyCompany] of Object.entries(legacySettings.perCompany || {})) {
    const company = settings.perCompany?.[companyId];
    if (!company || typeof company !== "object" || Array.isArray(company)
      || !legacyCompany || typeof legacyCompany !== "object" || Array.isArray(legacyCompany)) {
      continue;
    }

    for (const prefix of ["smtp", "accountantSmtp"]) {
      const hostKey = `${prefix}Host`;
      const portKey = `${prefix}Port`;
      const userKey = `${prefix}User`;
      const passwordKey = `${prefix}Pass`;
      const legacyPassword = legacyCompany[passwordKey];
      const sameHost = String(company[hostKey] || "").trim().toLowerCase()
        === String(legacyCompany[hostKey] || "").trim().toLowerCase();
      const sameUser = String(company[userKey] || "").trim().toLowerCase()
        === String(legacyCompany[userKey] || "").trim().toLowerCase();
      const samePort = String(company[portKey] || 465) === String(legacyCompany[portKey] || 465);

      if (typeof legacyPassword !== "string" || !legacyPassword || legacyPassword === "********"
        || !sameHost || !sameUser || !samePort || company[passwordKey] === legacyPassword) {
        continue;
      }

      company[passwordKey] = legacyPassword;
      changed = true;
    }
  }
  return changed;
}

function encodeSettingPath(pathSegments) {
  return `/${pathSegments.map((segment) => String(segment)
    .replace(/~/g, "~0")
    .replace(/\//g, "~1")).join("/")}`;
}

function decodeSettingPath(settingKey) {
  if (!String(settingKey).startsWith("/")) {
    throw new Error("Kľúč nastavenia nemá platný formát.");
  }
  return settingKey.slice(1).split("/").map((segment) => segment
    .replace(/~1/g, "/")
    .replace(/~0/g, "~"));
}

function flattenSettings(settings) {
  assertSettingsObject(settings);
  const rows = [];
  const visit = (value, pathSegments) => {
    if (value === undefined) return;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value).filter(([, child]) => child !== undefined);
      if (entries.length === 0) {
        rows.push([encodeSettingPath(pathSegments), value]);
        return;
      }
      for (const [key, child] of entries) visit(child, [...pathSegments, key]);
      return;
    }
    rows.push([encodeSettingPath(pathSegments), value]);
  };

  for (const [key, value] of Object.entries(settings)) visit(value, [key]);
  return rows;
}

function unflattenSettings(rows) {
  const settings = {};
  for (const [settingKey, value] of rows) {
    const pathSegments = decodeSettingPath(settingKey);
    if (pathSegments.length === 0) {
      throw new Error("Kľúč nastavenia nemôže byť prázdny.");
    }

    let target = settings;
    for (let index = 0; index < pathSegments.length; index++) {
      const segment = pathSegments[index];
      const isLeaf = index === pathSegments.length - 1;
      if (isLeaf) {
        Object.defineProperty(target, segment, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        continue;
      }

      if (!Object.prototype.hasOwnProperty.call(target, segment)) {
        Object.defineProperty(target, segment, {
          value: {},
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else if (!target[segment] || typeof target[segment] !== "object" || Array.isArray(target[segment])) {
        throw new Error("Nastavenia obsahujú nekompatibilné kľúče.");
      }
      target = target[segment];
    }
  }
  return settings;
}

async function getTableColumns(connection, tableName) {
  const [rows] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName],
  );
  return new Set(rows.map((row) => row.COLUMN_NAME));
}

async function replaceSettingsRows(connection, settings, tableName) {
  const rows = flattenSettings(settings);
  await connection.beginTransaction();
  try {
    await connection.execute(`DELETE FROM ${tableName}`);
    for (const [settingKey, settingValue] of rows) {
      await connection.execute(
        `INSERT INTO ${tableName} (setting_key, setting_value) VALUES (?, ?)`,
        [settingKey, JSON.stringify(settingValue)],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function ensureSettingsSchema(connection) {
  let columns = await getTableColumns(connection, "app_settings");
  const hasSettingsTable = columns.size > 0;
  const hasNormalizedColumns = columns.has("setting_key") && columns.has("setting_value");
  if (hasNormalizedColumns) {
    await normalizeSettingsRows(connection);
    return;
  }

  if (hasSettingsTable && columns.has("payload")) {
    await connection.query(SETTINGS_ENTRIES_TABLE_SQL);
    const [backupRows] = await connection.execute(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_settings_legacy'`,
    );
    if (backupRows.length > 0) {
      throw new Error(
        "Nastavenia sú v nejednoznačnom stave migrácie. Pôvodná tabuľka app_settings_legacy už existuje.",
      );
    }

    const [legacyRows] = await connection.execute(
      "SELECT payload FROM app_settings WHERE id = 1",
    );
    const [entryRows] = await connection.execute(
      "SELECT setting_key FROM app_settings_entries LIMIT 1",
    );
    if (legacyRows.length > 0 && entryRows.length === 0) {
      const settings = parseJsonValue(legacyRows[0].payload);
      assertSettingsObject(settings);
      await replaceSettingsRows(connection, settings, "app_settings_entries");
    }

    await connection.query(
      "RENAME TABLE app_settings TO app_settings_legacy, app_settings_entries TO app_settings",
    );
    return;
  }

  const entryColumns = await getTableColumns(connection, "app_settings_entries");
  if (!hasSettingsTable && entryColumns.has("setting_key") && entryColumns.has("setting_value")) {
    await connection.query("RENAME TABLE app_settings_entries TO app_settings");
    return;
  }
  if (!hasSettingsTable) {
    await connection.query(NORMALIZED_SETTINGS_TABLE_SQL);
    return;
  }

  throw new Error("Štruktúra tabuľky app_settings nie je podporovaná.");
}

async function readSettingsRows(connection) {
  const [rows] = await connection.execute(
    `SELECT setting_key, CAST(setting_value AS CHAR) AS setting_value_json
     FROM app_settings ORDER BY setting_key`,
  );
  if (rows.length === 0) return {};

  const values = rows.map(parseSettingsRow);
  const pathKeys = values.filter(([key]) => String(key).startsWith("/")).length;
  if (pathKeys === values.length) return unflattenSettings(values);
  if (pathKeys > 0) throw new Error("Nastavenia obsahujú zmiešané formáty kľúčov.");
  return Object.fromEntries(values);
}

async function normalizeSettingsRows(connection) {
  const settings = await readSettingsRows(connection);
  const [rows] = await connection.execute(
    "SELECT setting_key, CAST(setting_value AS CHAR) AS setting_value_json FROM app_settings",
  );
  const hasEmptyLegacyLogo = rows.some(isEmptyLegacyUserLogo);
  const hasRawLegacyLogo = rows.some(isRawLegacyUserLogo);
  const hasFlatKeys = rows.some((row) => !String(row.setting_key).startsWith("/"));
  if (hasEmptyLegacyLogo) {
    for (const userSettings of Object.values(settings.users || {})) {
      if (userSettings && typeof userSettings === "object" && userSettings.customLogoBase64 === "") {
        delete userSettings.customLogoBase64;
      }
    }
  }
  if (hasEmptyLegacyLogo || hasRawLegacyLogo || (rows.length > 0 && hasFlatKeys)) {
    await replaceSettingsRows(connection, settings, "app_settings");
  }
}

async function settingsWithLogoAssets(connection, settings) {
  assertSettingsObject(settings);
  const storedSettings = JSON.parse(JSON.stringify(settings));
  for (const userSettings of Object.values(storedSettings.users || {})) {
    if (!userSettings || typeof userSettings !== "object" || Array.isArray(userSettings)) continue;
    const assetHash = await storeImageDataUri(
      connection,
      userSettings.customLogoBase64 || null,
    );
    delete userSettings.customLogoBase64;
    if (assetHash) userSettings.customLogoAssetHash = assetHash;
    else delete userSettings.customLogoAssetHash;
  }
  return storedSettings;
}

async function hydrateSettingsLogoAssets(connection, settings) {
  for (const userSettings of Object.values(settings.users || {})) {
    if (!userSettings || typeof userSettings !== "object" || Array.isArray(userSettings)) continue;
    const assetHash = userSettings.customLogoAssetHash;
    delete userSettings.customLogoAssetHash;
    if (assetHash) {
      userSettings.customLogoBase64 = await loadImageDataUri(connection, assetHash);
    }
  }
  return settings;
}

async function migrateLegacyUserLogoAssets(connection) {
  const settings = await readSettingsRows(connection);
  const hasLegacyLogo = Object.values(settings.users || {}).some((userSettings) =>
    userSettings && typeof userSettings === "object"
      && typeof userSettings.customLogoBase64 === "string"
      && userSettings.customLogoBase64.length > 0);
  if (!hasLegacyLogo) return;
  await replaceSettingsRows(
    connection,
    await settingsWithLogoAssets(connection, settings),
    "app_settings",
  );
}

async function getSettings(defaultSettings = {}) {
  const connection = await getConnection();
  try {
    await ensureMediaAssetsTable(connection);
    await ensureSettingsSchema(connection);
    await normalizeSettingsRows(connection);
    await migrateLegacyUserLogoAssets(connection);
    const settings = await hydrateSettingsLogoAssets(connection, await readSettingsRows(connection));
    return Object.keys(settings).length > 0 ? settings : { ...defaultSettings };
  } finally {
    connection.release();
  }
}

async function saveSettings(settings) {
  const connection = await getConnection();
  try {
    await ensureMediaAssetsTable(connection);
    await ensureSettingsSchema(connection);
    const storedSettings = await settingsWithLogoAssets(connection, settings);
    await replaceSettingsRows(connection, storedSettings, "app_settings");
  } finally {
    connection.release();
  }
}

async function restoreCompanies(connection, rows) {
  const assetCache = new Map();
  return Promise.all(rows.map(async (row) => {
    const company = restoreRecord(row, COMPANY_FIELDS);
    if (row.logo_asset_hash) {
      const assetHash = String(row.logo_asset_hash);
      if (!assetCache.has(assetHash)) {
        assetCache.set(assetHash, await loadImageDataUri(connection, assetHash));
      }
      company.logoBase64 = assetCache.get(assetHash);
    }
    return company;
  }));
}

async function getCompanies() {
  const connection = await getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM companies ORDER BY created_at, id",
    );
    return await restoreCompanies(connection, rows);
  } finally {
    connection.release();
  }
}

async function getCompany(companyId) {
  const connection = await getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM companies WHERE id = ?",
      [String(companyId)],
    );
    if (!rows.length) return null;
    return (await restoreCompanies(connection, rows))[0];
  } finally {
    connection.release();
  }
}

async function saveCompany(company) {
  if (!company?.id) throw new Error("Firma musí mať ID.");
  const connection = await getConnection();
  try {
    const fields = Object.keys(COMPANY_FIELDS);
    const columns = [
      "id",
      ...fields.map((field) => COMPANY_FIELDS[field]),
      "logo_asset_hash",
      "metadata",
    ];
    const knownFields = new Set(["id", ...fields, "logoBase64", "logoAssetHash"]);
    const logoAssetHash = await storeImageDataUri(connection, company.logoBase64 || null);
    const values = [
      String(company.id),
      ...getCompanyValues(company),
      logoAssetHash,
      JSON.stringify(pickMetadata(company, knownFields)),
    ];
    const updates = columns.slice(1).map((column) => `${column} = VALUES(${column})`);
    await connection.execute(
      `INSERT INTO companies (${columns.join(", ")})
       VALUES (${columns.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${updates.join(", ")}`,
      values,
    );
  } finally {
    connection.release();
  }
}

async function deleteCompany(companyId) {
  const connection = await getConnection();
  try {
    await connection.execute("DELETE FROM companies WHERE id = ?", [String(companyId)]);
  } finally {
    connection.release();
  }
}

async function insertLegacyCompaniesIfDatabaseEmpty(connection, companiesPath) {
  if (!fs.existsSync(companiesPath)) return;
  const [existingRows] = await connection.execute("SELECT id FROM companies LIMIT 1");
  if (existingRows.length > 0) return;

  const companies = JSON.parse(fs.readFileSync(companiesPath, "utf8"));
  if (!Array.isArray(companies)) throw new Error("Súbor starých firiem má neplatný formát.");
  for (const company of companies) {
    if (!company?.id) continue;
    await insertNormalizedCompany(connection, company, undefined, undefined, "companies");
  }
}

async function insertLegacyClientsIfDatabaseEmpty(connection, clientsPath) {
  if (!fs.existsSync(clientsPath)) return;
  const [existingRows] = await connection.execute("SELECT id FROM clients LIMIT 1");
  if (existingRows.length > 0) return;

  const clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
  if (!Array.isArray(clients)) throw new Error("Súbor starých klientov má neplatný formát.");
  for (const client of clients) {
    if (!client?.id) continue;
    await insertNormalizedClient(connection, client, undefined, undefined, {
      clients: "clients",
      roles: "client_roles",
      companies: "client_company_access",
      remoteIds: "client_remote_ids",
    });
  }
}

function clearLegacyCountersForCompany(dataDirectory, companyId) {
  const counterPath = path.join(dataDirectory, "counter.json");
  if (!fs.existsSync(counterPath)) return false;

  const counters = JSON.parse(fs.readFileSync(counterPath, "utf8"));
  if (!counters || typeof counters !== "object" || Array.isArray(counters)) {
    throw new Error("Súbor starého číslovania má neplatný formát.");
  }

  let changed = false;
  const companyCounters = counters[String(companyId)];
  if (companyCounters && typeof companyCounters === "object") {
    delete counters[String(companyId)];
    changed = true;
  }

  // Staršie globálne čítače sa pri štarte kopírujú do všetkých firiem.
  for (const [key, value] of Object.entries(counters)) {
    if (typeof value === "number") {
      delete counters[key];
      changed = true;
    }
  }

  if (changed) fs.writeFileSync(counterPath, JSON.stringify(counters, null, 2));
  return changed;
}

function getCompanyScopedLegacyCounterEntries(counters) {
  return Object.entries(counters || {}).flatMap(([companyId, values]) => {
    if (!values || typeof values !== "object" || Array.isArray(values)) return [];
    return Object.entries(values).map(([documentType, lastNumber]) => ({
      companyId,
      documentType,
      lastNumber,
    }));
  });
}

function clearLegacyCounterForSequence(dataDirectory, companyId, documentType) {
  const counterPath = path.join(dataDirectory, "counter.json");
  if (!fs.existsSync(counterPath)) return false;

  const counters = JSON.parse(fs.readFileSync(counterPath, "utf8"));
  if (!counters || typeof counters !== "object" || Array.isArray(counters)) {
    throw new Error("Súbor starého číslovania má neplatný formát.");
  }

  const types = String(documentType).toUpperCase() === "PP"
    ? ["PP", "FA", "VF"]
    : [String(documentType).toUpperCase()];
  let changed = false;
  const companyCounters = counters[String(companyId)];
  if (companyCounters && typeof companyCounters === "object" && !Array.isArray(companyCounters)) {
    for (const type of types) {
      if (Object.prototype.hasOwnProperty.call(companyCounters, type)) {
        delete companyCounters[type];
        changed = true;
      }
    }
    if (Object.keys(companyCounters).length === 0) delete counters[String(companyId)];
  }

  for (const type of types) {
    if (typeof counters[type] === "number") {
      delete counters[type];
      changed = true;
    }
  }

  if (changed) fs.writeFileSync(counterPath, JSON.stringify(counters, null, 2));
  return changed;
}

async function getClients() {
  const connection = await getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT * FROM clients ORDER BY created_at, id",
    );
    if (rows.length === 0) return [];

    const clientIds = rows.map((row) => String(row.id));
    const placeholders = clientIds.map(() => "?").join(", ");
    const [[roleRows], [companyRows], [remoteRows]] = await Promise.all([
      connection.execute(
        `SELECT client_id, role FROM client_roles WHERE client_id IN (${placeholders})`,
        clientIds,
      ),
      connection.execute(
        `SELECT client_id, company_id FROM client_company_access WHERE client_id IN (${placeholders})`,
        clientIds,
      ),
      connection.execute(
        `SELECT client_id, company_id, remote_client_id, remote_data
         FROM client_remote_ids WHERE client_id IN (${placeholders})`,
        clientIds,
      ),
    ]);

    const rolesByClient = new Map();
    for (const { client_id: clientId, role } of roleRows) {
      if (!rolesByClient.has(String(clientId))) rolesByClient.set(String(clientId), []);
      rolesByClient.get(String(clientId)).push(role);
    }
    const companiesByClient = new Map();
    for (const { client_id: clientId, company_id: companyId } of companyRows) {
      if (!companiesByClient.has(String(clientId))) companiesByClient.set(String(clientId), []);
      companiesByClient.get(String(clientId)).push(String(companyId));
    }
    const remoteIdsByClient = new Map();
    for (const row of remoteRows) {
      const clientId = String(row.client_id);
      if (!remoteIdsByClient.has(clientId)) remoteIdsByClient.set(clientId, {});
      const remoteData = parseDatabaseJson(row.remote_data) || {};
      if (row.remote_client_id !== null) remoteData.client = String(row.remote_client_id);
      remoteIdsByClient.get(clientId)[String(row.company_id)] = remoteData;
    }

    return rows.map((row) => {
      const client = restoreRecord(row, CLIENT_FIELDS);
      client.roles = rolesByClient.get(String(row.id)) || [];
      client.allowedCompanies = companiesByClient.get(String(row.id)) || [];
      const remoteIds = remoteIdsByClient.get(String(row.id));
      const legacyRemoteIds = parseDatabaseJson(row.legacy_fakturuj_ids);
      if (remoteIds && legacyRemoteIds) {
        client.fakturujIds = { ...legacyRemoteIds, ...remoteIds };
      } else if (remoteIds) {
        client.fakturujIds = remoteIds;
      } else if (legacyRemoteIds) {
        client.fakturujIds = legacyRemoteIds;
      }
      return client;
    });
  } finally {
    connection.release();
  }
}

async function saveClient(client) {
  if (!client?.id) throw new Error("Klient musí mať ID.");
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const fields = Object.keys(CLIENT_FIELDS);
    const columns = ["id", ...fields.map((field) => CLIENT_FIELDS[field]), "legacy_fakturuj_ids", "metadata"];
    const knownFields = new Set([
      "id", ...fields, "roles", "allowedCompanies", "fakturujIds",
    ]);
    const { companyRemoteIds: remoteEntries, legacyRemoteIds } = partitionRemoteIds(client.fakturujIds);
    const values = [
      String(client.id),
      ...getClientValues(client),
      legacyRemoteIds,
      JSON.stringify(pickMetadata(client, knownFields)),
    ];
    const updates = columns.slice(1).map((column) => `${column} = VALUES(${column})`);
    await connection.execute(
      `INSERT INTO clients (${columns.join(", ")})
       VALUES (${columns.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${updates.join(", ")}`,
      values,
    );

    const clientId = String(client.id);
    await connection.execute("DELETE FROM client_roles WHERE client_id = ?", [clientId]);
    await connection.execute("DELETE FROM client_company_access WHERE client_id = ?", [clientId]);
    await connection.execute("DELETE FROM client_remote_ids WHERE client_id = ?", [clientId]);
    for (const role of new Set((Array.isArray(client.roles) ? client.roles : [])
      .map((value) => String(value).trim()).filter(Boolean))) {
      await connection.execute(
        "INSERT INTO client_roles (client_id, role) VALUES (?, ?)",
        [clientId, role],
      );
    }
    for (const companyId of new Set((Array.isArray(client.allowedCompanies) ? client.allowedCompanies : [])
      .map(String).filter(Boolean))) {
      await connection.execute(
        "INSERT INTO client_company_access (client_id, company_id) VALUES (?, ?)",
        [clientId, companyId],
      );
    }
    for (const [companyId, remoteData] of remoteEntries) {
      await connection.execute(
        `INSERT INTO client_remote_ids (client_id, company_id, remote_client_id, remote_data)
         VALUES (?, ?, ?, ?)`,
        [
          clientId,
          String(companyId),
          remoteData.client == null ? null : String(remoteData.client),
          JSON.stringify(remoteData),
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

async function deleteClient(clientId) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute("DELETE FROM client_roles WHERE client_id = ?", [String(clientId)]);
    await connection.execute("DELETE FROM client_company_access WHERE client_id = ?", [String(clientId)]);
    await connection.execute("DELETE FROM client_remote_ids WHERE client_id = ?", [String(clientId)]);
    await connection.execute("DELETE FROM clients WHERE id = ?", [String(clientId)]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getCatalogItems(companyId) {
  const connection = await getConnection();
  try {
    const [[rows], [priceRows]] = await Promise.all([
      connection.execute(
        `SELECT * FROM catalog_items
       WHERE company_id = ?
       ORDER BY position`,
        [String(companyId)],
      ),
      connection.execute(
        `SELECT item_id, currency, unit_price, vat_rate
         FROM catalog_item_prices WHERE company_id = ? ORDER BY item_id, currency`,
        [String(companyId)],
      ),
    ]);
    const pricesByItem = new Map();
    for (const row of priceRows) {
      const itemId = String(row.item_id);
      if (!pricesByItem.has(itemId)) pricesByItem.set(itemId, {});
      pricesByItem.get(itemId)[String(row.currency)] = {
        price: Number(row.unit_price),
        vatRate: Number(row.vat_rate),
      };
    }
    return rows.map((row) => {
      const item = parseDatabaseJson(row.metadata) || {};
      item._id = String(row.item_id);
      item["Kód"] = row.code || "";
      item["Názov *"] = row.name || "";
      item["Popis"] = row.description || "";
      item["Merná jednotka"] = row.unit || "ks";
      if (row.stock !== null) item["Množstvo na sklade"] = Number(row.stock);
      if (row.min_stock !== null) item["Minimálna zásoba"] = Number(row.min_stock);
      if (row.color !== null) item["Farba"] = row.color;
      if (row.local_changed) item.localChanged = true;
      const prices = pricesByItem.get(String(row.item_id)) || {};
      if (Object.keys(prices).length > 0) {
        item.Ceny = prices;
        const euroPrice = prices.EUR;
        if (euroPrice) {
          item["Cena bez DPH *"] = euroPrice.price;
          item["DPH %"] = euroPrice.vatRate;
        }
      }
      return item;
    });
  } finally {
    connection.release();
  }
}

async function replaceCatalogItems(companyId, items) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      "DELETE FROM catalog_items WHERE company_id = ?",
      [String(companyId)],
    );
    for (let index = 0; index < items.length; index++) {
      await insertCatalogItem(connection, companyId, items[index], index + 1);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getCounter(companyId, documentType, year) {
  const connection = await getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT last_number FROM number_counters
       WHERE company_id = ? AND document_type = ? AND year_value = ?`,
      [String(companyId), String(documentType).toUpperCase(), String(year)],
    );
    return rows.length ? Number(rows[0].last_number) : 0;
  } finally {
    connection.release();
  }
}

async function reserveCounter(companyId, documentType, year, value) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO number_counters (company_id, document_type, year_value, last_number)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         last_number = GREATEST(last_number, VALUES(last_number))`,
      [String(companyId), String(documentType).toUpperCase(), String(year), Number(value)],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function allocateNextCounter(companyId, documentType, year, highestExisting) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT IGNORE INTO number_counters (company_id, document_type, year_value, last_number)
       VALUES (?, ?, ?, 0)`,
      [String(companyId), String(documentType).toUpperCase(), String(year)],
    );
    const [rows] = await connection.execute(
      `SELECT last_number FROM number_counters
       WHERE company_id = ? AND document_type = ? AND year_value = ?
       FOR UPDATE`,
      [String(companyId), String(documentType).toUpperCase(), String(year)],
    );
    if (rows.length !== 1) throw new Error("Čítač poradových čísel sa nenašiel.");
    const nextNumber = Math.max(Number(rows[0].last_number) || 0, Number(highestExisting) || 0) + 1;
    await connection.execute(
      `UPDATE number_counters SET last_number = ?
       WHERE company_id = ? AND document_type = ? AND year_value = ?`,
      [
        nextNumber,
        String(companyId),
        String(documentType).toUpperCase(),
        String(year),
      ],
    );
    await connection.commit();
    return nextNumber;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function setCounterIfUnchanged(companyId, documentType, year, expectedValue, value) {
  const connection = await getConnection();
  try {
    const [result] = await connection.execute(
      `UPDATE number_counters SET last_number = ?
       WHERE company_id = ? AND document_type = ? AND year_value = ? AND last_number = ?`,
      [
        Number(value),
        String(companyId),
        String(documentType).toUpperCase(),
        String(year),
        Number(expectedValue),
      ],
    );
    return result.affectedRows === 1;
  } finally {
    connection.release();
  }
}

async function reconcileNumberCountersOnce(resolveHighestExisting) {
  if (typeof resolveHighestExisting !== "function") {
    throw new TypeError("Oprava číselníkov vyžaduje funkciu na zistenie existujúcich čísel.");
  }

  const connection = await getConnection();
  let alreadyCompleted;
  let counters;
  try {
    const [migrationRows] = await connection.execute(
      "SELECT migration_key FROM app_data_migrations WHERE migration_key = ?",
      [COMPANY_SCOPED_NUMBER_COUNTERS_MIGRATION_KEY],
    );
    alreadyCompleted = migrationRows.length > 0;
    if (!alreadyCompleted) {
      const [rows] = await connection.execute(
        `SELECT company_id, document_type, year_value, last_number
         FROM number_counters`,
      );
      counters = rows;
    }
  } finally {
    connection.release();
  }
  if (alreadyCompleted) return 0;

  let repaired = 0;
  for (const counter of counters) {
    const companyId = String(counter.company_id);
    const documentType = String(counter.document_type).toUpperCase();
    const year = String(counter.year_value);
    const currentValue = Number(counter.last_number) || 0;
    const highestExisting = Number(await resolveHighestExisting({
      companyId,
      documentType,
      year,
      currentValue,
    }));
    if (!Number.isSafeInteger(highestExisting) || highestExisting < 0) {
      throw new Error(`Číslovanie ${documentType} firmy ${companyId} za rok ${year} vrátilo neplatný index.`);
    }
    if (highestExisting >= currentValue) continue;
    if (await setCounterIfUnchanged(
      companyId,
      documentType,
      year,
      currentValue,
      highestExisting,
    )) {
      repaired += 1;
    }
  }

  const markerConnection = await getConnection();
  try {
    await markerConnection.execute(
      "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
      [COMPANY_SCOPED_NUMBER_COUNTERS_MIGRATION_KEY],
    );
  } finally {
    markerConnection.release();
  }
  return repaired;
}

async function migrateLegacyData(dataDirectory, defaultSettings) {
  const settingsPath = path.join(dataDirectory, "settings.json");
  const companiesPath = path.join(dataDirectory, "companies.json");
  const clientsPath = path.join(dataDirectory, "clients.json");
  const counterPath = path.join(dataDirectory, "counter.json");

  const connection = await getConnection();
  let hasLegacyImportCompleted = false;
  try {
    await ensureMediaAssetsTable(connection);
    await ensureSettingsSchema(connection);
    await connection.query(DATA_MIGRATIONS_TABLE_SQL);
    await migrateLegacyUserLogoAssets(connection);
    await normalizeLegacyMasterData(connection);
    await ensureCompanyLogoStorage(connection);
    const [migrationRows] = await connection.execute(
      "SELECT migration_key FROM app_data_migrations WHERE migration_key = ?",
      [LEGACY_DATA_MIGRATION_KEY],
    );
    hasLegacyImportCompleted = migrationRows.length > 0;

    if (!hasLegacyImportCompleted) {
      const existingSettings = await readSettingsRows(connection);
      if (Object.keys(existingSettings).length === 0) {
        const settings = fs.existsSync(settingsPath)
          ? JSON.parse(fs.readFileSync(settingsPath, "utf8"))
          : defaultSettings;
        await replaceSettingsRows(
          connection,
          await settingsWithLogoAssets(connection, settings),
          "app_settings",
        );
      }
      await insertLegacyCompaniesIfDatabaseEmpty(connection, companiesPath);
      await insertLegacyClientsIfDatabaseEmpty(connection, clientsPath);
    }

    const [smtpMigrationRows] = await connection.execute(
      "SELECT migration_key FROM app_data_migrations WHERE migration_key = ?",
      [LEGACY_SMTP_CREDENTIALS_MIGRATION_KEY],
    );
    if (smtpMigrationRows.length === 0) {
      if (fs.existsSync(settingsPath)) {
        const legacySettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
        assertSettingsObject(legacySettings);
        const currentSettings = await readSettingsRows(connection);
        if (mergeLegacySmtpPasswords(currentSettings, legacySettings)) {
          await replaceSettingsRows(connection, currentSettings, "app_settings");
        }
      }
      await connection.execute(
        "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
        [LEGACY_SMTP_CREDENTIALS_MIGRATION_KEY],
      );
    }
  } finally {
    connection.release();
  }

  if (hasLegacyImportCompleted) return;

  if (fs.existsSync(counterPath)) {
    const counters = JSON.parse(fs.readFileSync(counterPath, "utf8"));
    const currentYear = String(new Date().getFullYear());
    for (const { companyId, documentType, lastNumber } of getCompanyScopedLegacyCounterEntries(counters)) {
      await reserveCounter(companyId, documentType, currentYear, Number(lastNumber) || 0);
    }
  }

  const migrationConnection = await getConnection();
  try {
    await migrationConnection.execute(
      "INSERT IGNORE INTO app_data_migrations (migration_key) VALUES (?)",
      [LEGACY_DATA_MIGRATION_KEY],
    );
  } finally {
    migrationConnection.release();
  }
}

module.exports = {
  flattenSettings,
  getCompanyScopedLegacyCounterEntries,
  mergeLegacySmtpPasswords,
  parseSettingsRow,
  normalizeCatalogPrices,
  partitionRemoteIds,
  pickMetadata,
  restoreRecord,
  getSettings,
  saveSettings,
  unflattenSettings,
  getCompanies,
  getCompany,
  saveCompany,
  deleteCompany,
  clearLegacyCountersForCompany,
  getClients,
  saveClient,
  deleteClient,
  getCatalogItems,
  replaceCatalogItems,
  getCounter,
  reserveCounter,
  allocateNextCounter,
  setCounterIfUnchanged,
  reconcileNumberCountersOnce,
  clearLegacyCounterForSequence,
  migrateLegacyData,
};
