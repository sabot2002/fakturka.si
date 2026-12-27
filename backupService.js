const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const BACKUP_FORMAT = "fakturka-backup";
const BACKUP_VERSION = 1;
const MAX_BACKUP_SIZE = 2 * 1024 * 1024 * 1024;
const MAX_UNPACKED_SIZE = 10 * 1024 * 1024 * 1024;
const ENCRYPTED_BACKUP_MAGIC = Buffer.from("FAKTURKA1");
const ENCRYPTED_BACKUP_HEADER_SIZE = ENCRYPTED_BACKUP_MAGIC.length + 12;
const ENCRYPTED_BACKUP_TAG_SIZE = 16;
const SECRET_FIELDS = new Set(["smtpPass", "accountantSmtpPass", "imapPass"]);
const SETTINGS_PREFIX = "/perCompany/";
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_$]+$/;

function quoteIdentifier(value) {
  const identifier = String(value);
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error(`Databázový identifikátor má nepodporovaný formát: ${identifier}`);
  }
  return `\`${identifier}\``;
}

function encodeCompanyPathSegment(value) {
  return String(value).replace(/~/g, "~0").replace(/\//g, "~1");
}

function companySettingsPrefix(companyId) {
  return `${SETTINGS_PREFIX}${encodeCompanyPathSegment(companyId)}/`;
}

function redactCredentials(value) {
  if (Array.isArray(value)) return value.map(redactCredentials);
  if (!value || typeof value !== "object" || Buffer.isBuffer(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SECRET_FIELDS.has(key))
      .map(([key, child]) => [key, redactCredentials(child)]),
  );
}

function rowWithCredentialPolicy(row, includeCredentials) {
  if (includeCredentials) return row;
  const clean = { ...row };
  if (Object.hasOwn(clean, "setting_key")
    && SECRET_FIELDS.has(String(clean.setting_key).split("/").pop())) {
    return null;
  }
  for (const [key, value] of Object.entries(clean)) {
    if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
      clean[key] = redactCredentials(value);
    }
  }
  return clean;
}

function encodeJsonValue(_key, value) {
  if (Buffer.isBuffer(value)) {
    return { $fakturkaBackupBuffer: value.toString("base64") };
  }
  return value;
}

function prepareJsonValue(value) {
  if (Buffer.isBuffer(value)) return encodeJsonValue("", value);
  if (Array.isArray(value)) return value.map(prepareJsonValue);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, prepareJsonValue(child)]),
    );
  }
  return value;
}

function decodeJsonValue(_key, value) {
  if (value && typeof value === "object"
    && Object.keys(value).length === 1
    && typeof value.$fakturkaBackupBuffer === "string") {
    return Buffer.from(value.$fakturkaBackupBuffer, "base64");
  }
  return value;
}

function deriveBackupKey(encryptionKey) {
  if (typeof encryptionKey !== "string" || encryptionKey.trim().length < 32) {
    throw new Error("Pre zálohu nastavte na serveri BACKUP_ENCRYPTION_KEY s dĺžkou aspoň 32 znakov.");
  }
  return crypto.createHash("sha256").update(encryptionKey).digest();
}

async function encryptBackupFile(sourcePath, destinationPath, encryptionKey) {
  const key = deriveBackupKey(encryptionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const output = fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 });
  try {
    await new Promise((resolve, reject) => {
      output.once("error", reject);
      output.once("open", () => {
        output.write(Buffer.concat([ENCRYPTED_BACKUP_MAGIC, iv]));
        pipeline(fs.createReadStream(sourcePath), cipher, output).then(resolve, reject);
      });
    });
    fs.appendFileSync(destinationPath, cipher.getAuthTag());
  } catch (error) {
    fs.rmSync(destinationPath, { force: true });
    throw error;
  }
}

async function decryptBackupFile(sourcePath, destinationPath, encryptionKey) {
  const key = deriveBackupKey(encryptionKey);
  const fileSize = fs.statSync(sourcePath).size;
  const minimumSize = ENCRYPTED_BACKUP_HEADER_SIZE + ENCRYPTED_BACKUP_TAG_SIZE;
  if (fileSize < minimumSize) throw new Error("Súbor zálohy je poškodený alebo neúplný.");

  const descriptor = fs.openSync(sourcePath, "r");
  const header = Buffer.alloc(ENCRYPTED_BACKUP_HEADER_SIZE);
  const tag = Buffer.alloc(ENCRYPTED_BACKUP_TAG_SIZE);
  try {
    fs.readSync(descriptor, header, 0, header.length, 0);
    fs.readSync(descriptor, tag, 0, tag.length, fileSize - tag.length);
  } finally {
    fs.closeSync(descriptor);
  }
  if (!header.subarray(0, ENCRYPTED_BACKUP_MAGIC.length).equals(ENCRYPTED_BACKUP_MAGIC)) {
    throw new Error("Súbor nemá platný formát šifrovanej zálohy Fakturka.si.");
  }

  const iv = header.subarray(ENCRYPTED_BACKUP_MAGIC.length);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      fs.createReadStream(sourcePath, {
        start: ENCRYPTED_BACKUP_HEADER_SIZE,
        end: fileSize - ENCRYPTED_BACKUP_TAG_SIZE - 1,
      }),
      decipher,
      fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    fs.rmSync(destinationPath, { force: true });
    if (/authenticate|unsupported state|unable to authenticate/i.test(error.message)) {
      throw new Error("Zálohu sa nepodarilo dešifrovať. Skontrolujte BACKUP_ENCRYPTION_KEY alebo integritu súboru.");
    }
    throw error;
  }
}

function encodeSettingRows(rows, companyId, includeCredentials) {
  const prefix = companyId == null ? null : companySettingsPrefix(companyId);
  return rows
    .filter((row) => prefix == null || String(row.setting_key || "").startsWith(prefix))
    .map((row) => rowWithCredentialPolicy(row, includeCredentials))
    .filter(Boolean);
}

async function listBaseTables(connection) {
  const [rows] = await connection.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
  return rows.map((row) => String(Object.values(row)[0])).sort();
}

async function getTableDefinition(connection, tableName) {
  const table = quoteIdentifier(tableName);
  const [createResult, columnResult] = await Promise.all([
    connection.query(`SHOW CREATE TABLE ${table}`),
    connection.query(`SHOW COLUMNS FROM ${table}`),
  ]);
  const createRow = createResult[0]?.[0];
  const columnRows = columnResult[0] || [];
  const createSql = createRow?.["Create Table"] || Object.values(createRow || {})[1];
  if (typeof createSql !== "string" || !createSql.startsWith("CREATE TABLE")) {
    throw new Error(`Nepodarilo sa načítať definíciu tabuľky ${tableName}.`);
  }
  return {
    createSql,
    columns: columnRows.map((row) => ({
      name: String(row.Field),
      type: String(row.Type || ""),
    })),
  };
}

async function readTableRows(connection, tableName, whereSql = "", values = []) {
  const [rows] = await connection.execute(
    `SELECT * FROM ${quoteIdentifier(tableName)}${whereSql}`,
    values,
  );
  return rows;
}

async function queryByIds(connection, tableName, columnName, ids) {
  if (!ids.length) return [];
  const rows = [];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    const placeholders = chunk.map(() => "?").join(", ");
    rows.push(...await readTableRows(
      connection,
      tableName,
      ` WHERE ${quoteIdentifier(columnName)} IN (${placeholders})`,
      chunk,
    ));
  }
  return rows;
}

async function createDatabaseSnapshot(connection, {
  companyId = null,
  includeCredentials = false,
} = {}) {
  const tables = await listBaseTables(connection);
  const definitions = new Map();
  const snapshots = {};
  const companyDocumentIds = new Set();
  const companyAssetHashes = new Set();

  for (const tableName of tables) {
    definitions.set(tableName, await getTableDefinition(connection, tableName));
  }

  if (companyId != null && tables.includes("documents")) {
    const documentRows = await readTableRows(
      connection,
      "documents",
      " WHERE `company_id` = ?",
      [String(companyId)],
    );
    for (const row of documentRows) companyDocumentIds.add(String(row.id));
    snapshots.documents = documentRows;
  }

  if (companyId != null && tables.includes("companies")) {
    const companyDefinition = definitions.get("companies");
    const companyKey = companyDefinition.columns.some(({ name }) => name === "id")
      ? "id"
      : "company_id";
    snapshots.companies = await readTableRows(
      connection,
      "companies",
      ` WHERE ${quoteIdentifier(companyKey)} = ?`,
      [String(companyId)],
    );
    for (const row of snapshots.companies) {
      if (row.logo_asset_hash) companyAssetHashes.add(String(row.logo_asset_hash));
    }
  }

  for (const tableName of tables) {
    if (Object.hasOwn(snapshots, tableName)) continue;
    const { columns } = definitions.get(tableName);
    const columnNames = new Set(columns.map(({ name }) => name));
    let rows = [];

    if (companyId == null) {
      rows = await readTableRows(connection, tableName);
    } else if (columnNames.has("company_id")) {
      rows = await readTableRows(
        connection,
        tableName,
        " WHERE `company_id` = ?",
        [String(companyId)],
      );
    } else if (tableName === "app_settings" && columnNames.has("setting_key")) {
      rows = await readTableRows(connection, tableName);
      rows = encodeSettingRows(rows, companyId, includeCredentials);
    } else if (columnNames.has("document_id")) {
      rows = await queryByIds(connection, tableName, "document_id", [...companyDocumentIds]);
    } else if (columnNames.has("source_document_id") || columnNames.has("target_document_id")) {
      const sourceRows = columnNames.has("source_document_id")
        ? await queryByIds(connection, tableName, "source_document_id", [...companyDocumentIds])
        : [];
      const targetRows = columnNames.has("target_document_id")
        ? await queryByIds(connection, tableName, "target_document_id", [...companyDocumentIds])
        : [];
      rows = [...new Map(
        [...sourceRows, ...targetRows].map((row) => [
          JSON.stringify(prepareJsonValue(row)),
          row,
        ]),
      ).values()];
    } else if (tableName === "media_assets" && columnNames.has("asset_hash")) {
      rows = await queryByIds(connection, tableName, "asset_hash", [...companyAssetHashes]);
    } else {
      continue;
    }

    snapshots[tableName] = rows;
  }

  if (companyId != null && tables.includes("media_assets")) {
    for (const rows of Object.values(snapshots)) {
      for (const row of rows) {
        if (row.logo_asset_hash) companyAssetHashes.add(String(row.logo_asset_hash));
      }
    }
    const existingAssets = snapshots.media_assets || [];
    const existingHashes = new Set(existingAssets.map((row) => String(row.asset_hash)));
    const missingHashes = [...companyAssetHashes]
      .filter((assetHash) => !existingHashes.has(assetHash));
    snapshots.media_assets = [
      ...existingAssets,
      ...await queryByIds(connection, "media_assets", "asset_hash", missingHashes),
    ];
  }

  const database = {};
  for (const [tableName, rows] of Object.entries(snapshots)) {
    const filteredRows = companyId == null
      ? rows.map((row) => rowWithCredentialPolicy(row, includeCredentials)).filter(Boolean)
      : rows;
    database[tableName] = {
      createSql: definitions.get(tableName).createSql,
      columns: definitions.get(tableName).columns,
      rows: filteredRows,
    };
  }
  return database;
}

function walkFiles(directory, relativeDirectory = "") {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Záloha nepodporuje symbolické odkazy: ${relativePath}`);
    }
    if (entry.isDirectory()) {
      result.push(...walkFiles(absolutePath, relativePath));
    } else if (entry.isFile()) {
      result.push({ absolutePath, relativePath });
    } else {
      throw new Error(`Záloha narazila na nepodporovaný súbor: ${relativePath}`);
    }
  }
  return result;
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function inventoryFiles(directory, excludedRelativePaths = new Set()) {
  const files = walkFiles(directory)
    .filter(({ relativePath }) => !excludedRelativePaths.has(relativePath))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  const inventory = [];
  for (const { absolutePath, relativePath } of files) {
    inventory.push({
      path: relativePath,
      size: fs.statSync(absolutePath).size,
      sha256: await hashFile(absolutePath),
    });
  }
  return inventory;
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function copyCompanyData(sourceDirectory, destinationDirectory, companyId) {
  const safeCompanyId = String(companyId)
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120) || "unknown";

  for (const archiveName of ["documents", "expense-attachments"]) {
    const sourceRoot = path.join(sourceDirectory, archiveName);
    if (!fs.existsSync(sourceRoot)) continue;
    for (const file of walkFiles(sourceRoot)) {
      const segments = file.relativePath.split("/");
      const belongsToCompany = archiveName === "documents"
        ? (segments.length >= 3 && segments[1] === safeCompanyId)
          || (segments.length <= 2
            && path.extname(file.relativePath).toLowerCase() === ".xml"
            && fileContentHasCompanyId(file.absolutePath, companyId))
        : segments[0] === safeCompanyId;
      if (!belongsToCompany) continue;
      copyFile(
        file.absolutePath,
        path.join(destinationDirectory, archiveName, ...segments),
      );
    }
  }

  const counterPath = path.join(sourceDirectory, "counter.json");
  if (fs.existsSync(counterPath)) {
    const counters = JSON.parse(fs.readFileSync(counterPath, "utf8"));
    const companyCounters = counters?.[String(companyId)];
    if (companyCounters && typeof companyCounters === "object") {
      const companyCounterPath = path.join(destinationDirectory, "counter.json");
      fs.mkdirSync(path.dirname(companyCounterPath), { recursive: true });
      fs.writeFileSync(companyCounterPath, JSON.stringify({
        [String(companyId)]: companyCounters,
      }, null, 2));
    }
  }
}

function fileContentHasCompanyId(filePath, companyId) {
  const content = fs.readFileSync(filePath, "utf8");
  const escapedId = String(companyId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<companyId>\\s*${escapedId}\\s*</companyId>`, "i").test(content);
}

function restoreCompanyFiles(stagedDataDirectory, currentDataDirectory, companyId) {
  const safeCompanyId = String(companyId)
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120) || "unknown";
  const stagedFiles = walkFiles(stagedDataDirectory);

  function clearCompanyDocuments(directory, depth = 0) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth === 1 && entry.name === safeCompanyId) {
          fs.rmSync(entryPath, { recursive: true, force: true });
        } else {
          clearCompanyDocuments(entryPath, depth + 1);
        }
      } else if (entry.isFile()
        && path.extname(entry.name).toLowerCase() === ".xml"
        && fileContentHasCompanyId(entryPath, companyId)) {
        fs.rmSync(entryPath);
      }
    }
  }
  clearCompanyDocuments(path.join(currentDataDirectory, "documents"));
  fs.rmSync(
    path.join(currentDataDirectory, "expense-attachments", safeCompanyId),
    { recursive: true, force: true },
  );

  const counterPath = path.join(currentDataDirectory, "counter.json");
  const archivedCounterPath = path.join(stagedDataDirectory, "counter.json");
  let counters = {};
  if (fs.existsSync(counterPath)) {
    counters = JSON.parse(fs.readFileSync(counterPath, "utf8"));
  }
  if (fs.existsSync(archivedCounterPath)) {
    const archivedCounters = JSON.parse(fs.readFileSync(archivedCounterPath, "utf8"));
    if (Object.hasOwn(archivedCounters, String(companyId))) {
      counters[String(companyId)] = archivedCounters[String(companyId)];
    } else {
      delete counters[String(companyId)];
    }
  } else {
    delete counters[String(companyId)];
  }
  if (Object.keys(counters).length > 0 || fs.existsSync(counterPath)) {
    fs.writeFileSync(counterPath, JSON.stringify(counters, null, 2));
  }

  for (const file of stagedFiles) {
    const relativeParts = file.relativePath.split("/");
    if (relativeParts[0] === "counter.json") continue;
    copyFile(file.absolutePath, path.join(currentDataDirectory, ...relativeParts));
  }
}

async function runTar(args) {
  try {
    await execFileAsync("tar", args, { maxBuffer: 10 * 1024 * 1024 });
  } catch (error) {
    const details = error.stderr?.trim() || error.message;
    throw new Error(`Práca s archívom zálohy zlyhala: ${details}`);
  }
}

function safeArchivePath(value) {
  const normalized = String(value).replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized !== ""
    && !normalized.startsWith("/")
    && !/^[A-Za-z]:/.test(normalized)
    && normalized.split("/").every((segment) => segment !== "..");
}

async function createBackupArchive({
  pool,
  dataDirectory,
  outputPath,
  encryptionKey,
  scope = "FULL",
  companyId = null,
  companyName = null,
  includeCredentials = false,
}) {
  if (!pool || !dataDirectory || !outputPath) {
    throw new Error("Na vytvorenie zálohy chýbajú povinné nastavenia.");
  }
  deriveBackupKey(encryptionKey);
  if (!["FULL", "COMPANY"].includes(scope)) throw new Error("Neznámy rozsah zálohy.");
  if (scope === "COMPANY" && !String(companyId || "").trim()) {
    throw new Error("Pre firemnú zálohu vyberte firmu.");
  }

  const sourceDataDirectory = fs.realpathSync(dataDirectory);
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-backup-"));
  const packageDirectory = path.join(temporaryDirectory, "package");
  const dataRoot = path.join(packageDirectory, "data");
  const payloadPath = path.join(temporaryDirectory, "payload.tar.gz");
  fs.mkdirSync(dataRoot, { recursive: true });

  try {
    const connection = await pool.getConnection();
    let database;
    try {
      database = await createDatabaseSnapshot(connection, {
        companyId: scope === "COMPANY" ? String(companyId) : null,
        includeCredentials,
      });
    } finally {
      connection.release();
    }

    if (scope === "FULL") {
      fs.rmSync(dataRoot, { recursive: true, force: true });
      fs.symlinkSync(sourceDataDirectory, dataRoot, "dir");
    } else {
      copyCompanyData(sourceDataDirectory, dataRoot, String(companyId));
    }

    const excludedFiles = new Set([".backup-cloud.json", "settings.json"]);
    const dataFiles = (await inventoryFiles(
      scope === "FULL" ? sourceDataDirectory : dataRoot,
      scope === "FULL" ? excludedFiles : new Set(),
    )).map((file) => ({
      ...file,
      path: `data/${file.path}`,
    }));
    const databasePath = path.join(packageDirectory, "database.json");
    const databaseJson = JSON.stringify(prepareJsonValue(database));
    fs.writeFileSync(databasePath, databaseJson, { flag: "wx" });
    const databaseBuffer = Buffer.from(databaseJson);
    const dataSize = dataFiles.reduce((sum, file) => sum + file.size, 0);
    const manifest = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: new Date().toISOString(),
      scope,
      companyId: scope === "COMPANY" ? String(companyId) : null,
      companyName: scope === "COMPANY" ? String(companyName || companyId) : null,
      includeCredentials: Boolean(includeCredentials),
      dataRoot: "data",
      dataFiles,
      dataSize,
      databaseSize: databaseBuffer.length,
      databaseSha256: crypto.createHash("sha256").update(databaseBuffer).digest("hex"),
    };
    fs.writeFileSync(
      path.join(packageDirectory, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      { flag: "wx" },
    );

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const tarArguments = [
      "--exclude=data/.backup-cloud.json",
      "-czf",
      payloadPath,
      "-h",
      "-C",
      packageDirectory,
      "manifest.json",
      "database.json",
      "data",
    ];
    if (scope === "FULL") tarArguments.splice(0, 0, "--exclude=data/settings.json");
    await runTar(tarArguments);
    await encryptBackupFile(payloadPath, outputPath, encryptionKey);
    if (fs.statSync(outputPath).size > MAX_BACKUP_SIZE) {
      throw new Error("Záložný archív prekračuje limit 2 GB.");
    }
    return { outputPath, manifest };
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== BACKUP_FORMAT || manifest.version !== BACKUP_VERSION) {
    throw new Error("Súbor nie je podporovaná záloha Fakturka.si.");
  }
  if (!["FULL", "COMPANY"].includes(manifest.scope)) {
    throw new Error("Záloha obsahuje neplatný rozsah.");
  }
  if (manifest.scope === "COMPANY" && !String(manifest.companyId || "").trim()) {
    throw new Error("Firemná záloha neobsahuje identifikátor firmy.");
  }
  if (manifest.dataRoot !== "data" || !Array.isArray(manifest.dataFiles)) {
    throw new Error("Záloha neobsahuje platný zoznam súborov.");
  }
  if (!Number.isSafeInteger(manifest.databaseSize)
    || manifest.databaseSize < 0
    || !Number.isSafeInteger(manifest.dataSize)
    || manifest.dataSize < 0
    || manifest.databaseSize + manifest.dataSize > MAX_UNPACKED_SIZE) {
    throw new Error("Záloha prekračuje povolenú veľkosť po rozbalení.");
  }
  let actualDataSize = 0;
  for (const file of manifest.dataFiles) {
    if (!file || !safeArchivePath(file.path)
      || !file.path.startsWith("data/")
      || !Number.isSafeInteger(file.size)
      || file.size < 0
      || !/^[a-f0-9]{64}$/i.test(file.sha256 || "")) {
      throw new Error("Záloha obsahuje neplatný záznam súboru.");
    }
    actualDataSize += file.size;
  }
  if (actualDataSize !== manifest.dataSize) {
    throw new Error("Súčet veľkostí súborov v manifeste nesúhlasí.");
  }
}

async function extractVerifiedArchive(archivePath, destinationDirectory) {
  const { stdout: listing } = await execFileAsync("tar", ["-tzf", archivePath], {
    maxBuffer: 50 * 1024 * 1024,
  });
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (entries.some((entry) => !safeArchivePath(entry))) {
    throw new Error("Archív obsahuje nebezpečnú cestu.");
  }
  const { stdout: verboseListing } = await execFileAsync("tar", ["-tvzf", archivePath], {
    maxBuffer: 50 * 1024 * 1024,
  });
  const verboseEntries = verboseListing.split(/\r?\n/).filter(Boolean);
  if (verboseEntries.length !== entries.length
    || verboseEntries.some((entry) => !["-", "d"].includes(entry[0]))) {
    throw new Error("Archív môže obsahovať iba bežné súbory a priečinky.");
  }

  const manifestResult = await execFileAsync(
    "tar",
    ["-xOzf", archivePath, "manifest.json"],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  const manifest = JSON.parse(manifestResult.stdout);
  validateManifest(manifest);
  const manifestSize = Buffer.byteLength(manifestResult.stdout, "utf8");
  const archiveFiles = new Map([
    ["manifest.json", manifestSize],
    ["database.json", manifest.databaseSize],
    ...manifest.dataFiles.map((file) => [file.path, file.size]),
  ]);
  const seenEntries = new Set();
  let unpackedSize = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const rawEntry = entries[index];
    const isDirectory = verboseEntries[index][0] === "d";
    const entry = rawEntry.replace(/\/$/, "");
    if (!safeArchivePath(entry) || seenEntries.has(entry)) {
      throw new Error("Archív obsahuje nebezpečnú alebo duplicitnú cestu.");
    }
    seenEntries.add(entry);
    if (isDirectory) {
      if (entry !== "data" && !entry.startsWith("data/")) {
        throw new Error("Archív obsahuje neočakávaný priečinok.");
      }
      continue;
    }
    if (!archiveFiles.has(entry)) {
      throw new Error("Archív obsahuje neočakávaný súbor.");
    }
    const expectedSize = archiveFiles.get(entry);
    const verboseFields = verboseEntries[index].trim().split(/\s+/);
    const actualSize = [verboseFields[2], verboseFields[4]]
      .map(Number)
      .find((size) => Number.isSafeInteger(size) && size === expectedSize);
    if (actualSize === undefined) {
      throw new Error(`Veľkosť súboru ${entry} nesúhlasí s manifestom.`);
    }
    unpackedSize += actualSize;
    if (unpackedSize > MAX_UNPACKED_SIZE) {
      throw new Error("Archív prekračuje povolenú veľkosť po rozbalení.");
    }
  }
  for (const entry of archiveFiles.keys()) {
    if (!seenEntries.has(entry)) throw new Error(`Archív neobsahuje súbor ${entry}.`);
  }
  const databaseEntry = entries.find((entry) => entry === "database.json");
  if (!databaseEntry) throw new Error("Záloha neobsahuje databázové údaje.");

  await runTar(["-xzf", archivePath, "-C", destinationDirectory]);
  const databasePath = path.join(destinationDirectory, "database.json");
  const databaseBuffer = fs.readFileSync(databasePath);
  const actualHash = crypto.createHash("sha256").update(databaseBuffer).digest("hex");
  if (actualHash !== manifest.databaseSha256) {
    throw new Error("Kontrolný súčet databázovej zálohy nesúhlasí.");
  }

  const dataDirectory = path.join(destinationDirectory, "data");
  const extractedFiles = await inventoryFiles(dataDirectory);
  const expectedFiles = new Map(manifest.dataFiles.map((file) => [file.path, file]));
  if (extractedFiles.length !== expectedFiles.size) {
    throw new Error("Obsah archívu nezodpovedá manifestu zálohy.");
  }
  for (const file of extractedFiles) {
    const relativePath = `data/${file.path}`;
    const expected = expectedFiles.get(relativePath);
    if (!expected || expected.size !== file.size || expected.sha256 !== file.sha256) {
      throw new Error(`Kontrolný súčet súboru ${relativePath} nesúhlasí.`);
    }
  }
  return { manifest, database: JSON.parse(databaseBuffer.toString("utf8"), decodeJsonValue) };
}

function validateDatabaseSnapshot(database) {
  if (!database || typeof database !== "object" || Array.isArray(database)) {
    throw new Error("Záloha databázy má neplatný formát.");
  }
  for (const [tableName, snapshot] of Object.entries(database)) {
    quoteIdentifier(tableName);
    if (typeof snapshot?.createSql !== "string"
      || !snapshot.createSql.startsWith("CREATE TABLE")
      || !Array.isArray(snapshot.columns)
      || !Array.isArray(snapshot.rows)) {
      throw new Error(`Záloha tabuľky ${tableName} má neplatný formát.`);
    }
    for (const column of snapshot.columns) quoteIdentifier(column.name);
    for (const row of snapshot.rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)
        || Object.keys(row).some((key) => !snapshot.columns.some((column) => column.name === key))) {
        throw new Error(`Záloha obsahuje neplatný riadok tabuľky ${tableName}.`);
      }
    }
  }
}

async function ensureSnapshotTables(connection, database) {
  const existing = new Set(await listBaseTables(connection));
  for (const [tableName, snapshot] of Object.entries(database)) {
    if (!existing.has(tableName)) {
      throw new Error(
        `Databáza neobsahuje tabuľku ${tableName}. Aktualizujte schému aplikácie pred obnovou.`,
      );
    }
  }
}

function isJsonColumn(snapshot, column) {
  if (/^json(?:\s|$)/i.test(String(column.type || ""))) return true;
  const createSql = snapshot.createSql.replace(/[`"]/g, "");
  return new RegExp(`JSON_VALID\\s*\\(\\s*${column.name}\\s*\\)`, "i").test(createSql);
}

function normalizeSqlValue(value, isJsonColumnValue) {
  if (isJsonColumnValue) {
    const jsonValue = JSON.stringify(value === undefined ? null : value);
    if (jsonValue === undefined) {
      throw new Error("Hodnotu databázového stĺpca JSON sa nepodarilo zakódovať.");
    }
    return jsonValue;
  }
  if (value == null) return null;
  if (value && typeof value === "object" && !Buffer.isBuffer(value) && !(value instanceof Date)) {
    return JSON.stringify(value);
  }
  return value;
}

async function insertRows(connection, tableName, snapshot, { upsert = false } = {}) {
  if (!snapshot.rows.length) return;
  const columns = snapshot.columns.map(({ name }) => name);
  const jsonColumns = new Set(snapshot.columns
    .filter((column) => isJsonColumn(snapshot, column))
    .map(({ name }) => name));
  if (columns.length === 0) throw new Error(`Tabuľka ${tableName} nemá stĺpce.`);
  const quotedColumns = columns.map(quoteIdentifier).join(", ");
  const placeholders = columns.map(() => "?").join(", ");
  const updateSql = upsert
    ? ` ON DUPLICATE KEY UPDATE ${columns
      .filter((column) => !["id", "asset_hash", "setting_key"].includes(column))
      .map((column) => `${quoteIdentifier(column)} = VALUES(${quoteIdentifier(column)})`)
      .join(", ")}`
    : "";
  const statement = `INSERT INTO ${quoteIdentifier(tableName)} (${quotedColumns}) VALUES (${placeholders})${updateSql}`;
  for (const row of snapshot.rows) {
    await connection.execute(statement, columns.map((column) => (
      normalizeSqlValue(row[column], jsonColumns.has(column))
    )));
  }
}

async function getCurrentCompanyDocumentIds(connection, companyId) {
  const tables = new Set(await listBaseTables(connection));
  if (!tables.has("documents")) return [];
  const [rows] = await connection.execute(
    "SELECT id FROM `documents` WHERE `company_id` = ?",
    [String(companyId)],
  );
  return rows.map(({ id }) => String(id));
}

async function deleteRowsByIds(connection, tableName, columnName, ids) {
  if (!ids.length) return;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    const placeholders = chunk.map(() => "?").join(", ");
    await connection.execute(
      `DELETE FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier(columnName)} IN (${placeholders})`,
      chunk,
    );
  }
}

async function restoreFullDatabase(connection, database) {
  await ensureSnapshotTables(connection, database);
  const tables = await listBaseTables(connection);
  await connection.query("SET FOREIGN_KEY_CHECKS = 0");
  try {
    await connection.beginTransaction();
    for (const tableName of tables) {
      await connection.query(`DELETE FROM ${quoteIdentifier(tableName)}`);
    }
    for (const [tableName, snapshot] of Object.entries(database)) {
      await insertRows(connection, tableName, snapshot);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  }
}

async function restoreCompanyDatabase(connection, database, companyId) {
  await ensureSnapshotTables(connection, database);
  const tableNames = new Set(await listBaseTables(connection));
  const oldDocumentIds = await getCurrentCompanyDocumentIds(connection, companyId);
  const snapshotDocumentIds = (database.documents?.rows || []).map((row) => String(row.id));

  await connection.query("SET FOREIGN_KEY_CHECKS = 0");
  try {
    await connection.beginTransaction();
    for (const tableName of tableNames) {
      const snapshot = database[tableName];
      if (!snapshot) continue;
      const columns = new Set(snapshot.columns.map(({ name }) => name));
      if (tableName === "companies" && columns.has("id")) {
        await connection.execute("DELETE FROM `companies` WHERE `id` = ?", [String(companyId)]);
      } else if (columns.has("company_id")) {
        await connection.execute(
          `DELETE FROM ${quoteIdentifier(tableName)} WHERE \`company_id\` = ?`,
          [String(companyId)],
        );
      } else if (tableName === "app_settings" && columns.has("setting_key")) {
        const prefix = companySettingsPrefix(companyId);
        await connection.execute(
          "DELETE FROM `app_settings` WHERE LEFT(`setting_key`, CHAR_LENGTH(?)) = ?",
          [prefix, prefix],
        );
      } else {
        for (const column of ["document_id", "source_document_id", "target_document_id"]) {
          if (columns.has(column)) {
            await deleteRowsByIds(connection, tableName, column, oldDocumentIds);
          }
        }
      }
    }
    for (const [tableName, snapshot] of Object.entries(database)) {
      await insertRows(connection, tableName, snapshot, { upsert: tableName === "media_assets" });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  }
  return { oldDocumentIds, restoredDocumentIds: snapshotDocumentIds };
}

function replaceDirectory(sourceDirectory, destinationDirectory, previousDirectory) {
  const hadDestination = fs.existsSync(destinationDirectory);
  if (hadDestination) fs.renameSync(destinationDirectory, previousDirectory);
  try {
    fs.renameSync(sourceDirectory, destinationDirectory);
    return {
      rollback() {
        if (fs.existsSync(destinationDirectory)) {
          fs.rmSync(destinationDirectory, { recursive: true, force: true });
        }
        if (hadDestination && fs.existsSync(previousDirectory)) {
          fs.renameSync(previousDirectory, destinationDirectory);
        }
      },
      finalize() {
        if (hadDestination) fs.rmSync(previousDirectory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (fs.existsSync(destinationDirectory)) {
      fs.rmSync(destinationDirectory, { recursive: true, force: true });
    }
    if (hadDestination && fs.existsSync(previousDirectory)) {
      fs.renameSync(previousDirectory, destinationDirectory);
    }
    throw error;
  }
}

async function verifyBackupArchive({ archivePath, encryptionKey }) {
  if (!archivePath) throw new Error("Na overenie chýba súbor zálohy.");
  deriveBackupKey(encryptionKey);
  if (fs.statSync(archivePath).size > MAX_BACKUP_SIZE) {
    throw new Error("Súbor zálohy prekračuje limit 2 GB.");
  }
  const verificationDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-verify-"));
  const payloadPath = path.join(verificationDirectory, "payload.tar.gz");
  try {
    await decryptBackupFile(archivePath, payloadPath, encryptionKey);
    const { manifest, database } = await extractVerifiedArchive(
      payloadPath,
      verificationDirectory,
    );
    validateDatabaseSnapshot(database);
    return { manifest, database };
  } finally {
    fs.rmSync(verificationDirectory, { recursive: true, force: true });
  }
}

async function restoreBackupArchive({
  pool,
  dataDirectory,
  archivePath,
  encryptionKey,
  scope = null,
  companyId = null,
}) {
  if (!pool || !dataDirectory || !archivePath) {
    throw new Error("Na obnovu zálohy chýbajú povinné nastavenia.");
  }
  deriveBackupKey(encryptionKey);
  if (fs.statSync(archivePath).size > MAX_BACKUP_SIZE) {
    throw new Error("Súbor zálohy prekračuje limit 2 GB.");
  }
  const currentDataDirectory = fs.realpathSync(dataDirectory);
  const restoreParent = path.dirname(currentDataDirectory);
  const restoreDirectory = fs.mkdtempSync(path.join(restoreParent, ".fakturka-restore-"));
  const stagedDataDirectory = path.join(restoreDirectory, "data");
  const payloadPath = path.join(restoreDirectory, "payload.tar.gz");
  fs.mkdirSync(stagedDataDirectory, { recursive: true });
  try {
    await decryptBackupFile(archivePath, payloadPath, encryptionKey);
    const { manifest, database } = await extractVerifiedArchive(payloadPath, restoreDirectory);
    validateDatabaseSnapshot(database);
    if (scope != null && scope !== manifest.scope) {
      throw new Error("Zvolený rozsah obnovy sa nezhoduje s typom zálohy.");
    }
    const selectedCompanyId = companyId == null
      ? manifest.scope === "COMPANY" ? manifest.companyId : null
      : String(companyId);
    if (manifest.scope === "COMPANY" && selectedCompanyId !== manifest.companyId) {
      throw new Error("Vybraná firma sa nezhoduje s firmou v zálohe.");
    }
    if (manifest.scope === "FULL" && selectedCompanyId != null) {
      throw new Error("Úplnú zálohu obnovte ako úplnú, nie ako zálohu firmy.");
    }
    if (manifest.scope === "COMPANY" && selectedCompanyId == null) {
      throw new Error("Pre obnovu firemnej zálohy vyberte cieľovú firmu.");
    }

    if (manifest.scope === "COMPANY") {
      const connection = await pool.getConnection();
      const previousDatabase = await createDatabaseSnapshot(connection, {
        companyId: selectedCompanyId,
        includeCredentials: true,
      });
      const previousCompanyDataDirectory = path.join(restoreDirectory, "previous-company-data");
      fs.mkdirSync(previousCompanyDataDirectory, { recursive: true });
      copyCompanyData(currentDataDirectory, previousCompanyDataDirectory, selectedCompanyId);
      try {
        await restoreCompanyDatabase(connection, database, selectedCompanyId);
        try {
          restoreCompanyFiles(stagedDataDirectory, currentDataDirectory, selectedCompanyId);
        } catch (error) {
          const rollbackErrors = [];
          try {
            await restoreCompanyDatabase(connection, previousDatabase, selectedCompanyId);
          } catch (rollbackError) {
            rollbackErrors.push(`databáza: ${rollbackError.message}`);
          }
          try {
            restoreCompanyFiles(previousCompanyDataDirectory, currentDataDirectory, selectedCompanyId);
          } catch (rollbackError) {
            rollbackErrors.push(`súbory: ${rollbackError.message}`);
          }
          if (rollbackErrors.length > 0) {
            throw new Error(
              `Obnova firmy zlyhala (${error.message}) a návrat pôvodného stavu nebol úplný: ${rollbackErrors.join("; ")}.`,
            );
          }
          throw error;
        }
      } finally {
        connection.release();
      }
      return { scope: manifest.scope, companyId: selectedCompanyId };
    }

    const connection = await pool.getConnection();
    let previousDatabase;
    let databaseChanged = false;
    let directorySwap;
    try {
      previousDatabase = await createDatabaseSnapshot(connection, {
        includeCredentials: true,
      });
      const cloudConfigurationPath = path.join(currentDataDirectory, ".backup-cloud.json");
      const preservedCloudConfiguration = path.join(restoreDirectory, ".backup-cloud.json");
      if (fs.existsSync(cloudConfigurationPath)) {
        fs.copyFileSync(cloudConfigurationPath, preservedCloudConfiguration);
      }
      await restoreFullDatabase(connection, database);
      databaseChanged = true;
      directorySwap = replaceDirectory(
        path.join(restoreDirectory, "data"),
        currentDataDirectory,
        path.join(restoreDirectory, "previous-data"),
      );
      if (fs.existsSync(preservedCloudConfiguration)) {
        copyFile(
          preservedCloudConfiguration,
          path.join(currentDataDirectory, ".backup-cloud.json"),
        );
        fs.chmodSync(path.join(currentDataDirectory, ".backup-cloud.json"), 0o600);
      }
      directorySwap.finalize();
    } catch (error) {
      const rollbackErrors = [];
      if (directorySwap) {
        try {
          directorySwap.rollback();
        } catch (rollbackError) {
          rollbackErrors.push(`dátový priečinok: ${rollbackError.message}`);
        }
      }
      if (databaseChanged && previousDatabase) {
        try {
          await restoreFullDatabase(connection, previousDatabase);
        } catch (rollbackError) {
          rollbackErrors.push(`databáza: ${rollbackError.message}`);
        }
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Obnova zlyhala (${error.message}) a návrat pôvodného stavu nebol úplný: ${rollbackErrors.join("; ")}.`,
        );
      }
      throw error;
    } finally {
      connection.release();
    }
    return { scope: manifest.scope };
  } finally {
    fs.rmSync(restoreDirectory, { recursive: true, force: true });
  }
}

module.exports = {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  copyCompanyData,
  createBackupArchive,
  createDatabaseSnapshot,
  decryptBackupFile,
  deriveBackupKey,
  decodeJsonValue,
  encryptBackupFile,
  encodeJsonValue,
  extractVerifiedArchive,
  verifyBackupArchive,
  restoreBackupArchive,
  restoreCompanyDatabase,
  restoreCompanyFiles,
  restoreFullDatabase,
  safeArchivePath,
  validateDatabaseSnapshot,
  validateManifest,
  prepareJsonValue,
};
