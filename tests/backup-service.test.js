const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const test = require("node:test");
const { promisify } = require("node:util");
const yauzl = require("yauzl");
const {
  createBackupArchive,
  decodeJsonValue,
  decryptBackupFile,
  encryptBackupFile,
  extractVerifiedArchive,
  prepareJsonValue,
  restoreBackupArchive,
  restoreCompanyDatabase,
  restoreFullDatabase,
  safeArchivePath,
  validateManifest,
  verifyBackupArchive,
} = require("../backupService");
const {
  createBackupDataPart,
  createBackupSet,
  planDataParts,
  restoreBackupSet,
  verifyBackupSet,
} = require("../backupSetService");

const execFileAsync = promisify(execFile);

function createMockPool(tableRows, tableColumns) {
  const connection = {
    async query(sql) {
      if (sql.startsWith("SHOW FULL TABLES")) {
        return [Object.keys(tableRows).map((name) => ({
          [`Tables_in_test`]: name,
          Table_type: "BASE TABLE",
        })), []];
      }
      const createMatch = sql.match(/^SHOW CREATE TABLE `([^`]+)`$/);
      if (createMatch) {
        const name = createMatch[1];
        return [[{
          "Create Table": `CREATE TABLE \`${name}\` (${tableColumns[name]
            .map((column) => `\`${column.name}\` ${column.type || "TEXT"} NULL`)
            .join(", ")})`,
        }], []];
      }
      const columnsMatch = sql.match(/^SHOW COLUMNS FROM `([^`]+)`$/);
      if (columnsMatch) {
        return [tableColumns[columnsMatch[1]].map(({ name, type }) => ({
          Field: name,
          Type: type || "text",
        })), []];
      }
      throw new Error(`Unsupported query: ${sql}`);
    },
    async execute(sql, values = []) {
      const tableMatch = sql.match(/^SELECT \* FROM `([^`]+)`/);
      if (!tableMatch) throw new Error(`Unsupported execute: ${sql}`);
      let rows = [...(tableRows[tableMatch[1]] || [])];
      if (sql.includes("WHERE `company_id` = ?")) {
        rows = rows.filter((row) => String(row.company_id) === String(values[0]));
      } else if (sql.includes("WHERE `id` = ?")) {
        rows = rows.filter((row) => String(row.id) === String(values[0]));
      } else if (sql.includes("WHERE `document_id` IN")) {
        const ids = new Set(values.map(String));
        rows = rows.filter((row) => ids.has(String(row.document_id)));
      } else if (sql.includes("WHERE `asset_hash` IN")) {
        const ids = new Set(values.map(String));
        rows = rows.filter((row) => ids.has(String(row.asset_hash)));
      }
      return [rows, []];
    },
    release() {},
  };
  return { getConnection: async () => connection };
}

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-backup-test-"));
}

async function extractZipForLegacyTest(zipPath, destinationDirectory) {
  const zipFile = await yauzl.openPromise(zipPath, {
    autoClose: false,
    lazyEntries: true,
  });
  try {
    for await (const entry of zipFile.eachEntry()) {
      const outputPath = path.join(destinationDirectory, ...entry.fileName.split("/"));
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      await pipeline(
        await zipFile.openReadStreamPromise(entry),
        fs.createWriteStream(outputPath, { flags: "wx" }),
      );
    }
  } finally {
    if (zipFile.isOpen) zipFile.close();
  }
}

async function encryptZipAsLegacyTar(zipPath, workDirectory, entries, outputPath, key) {
  fs.mkdirSync(workDirectory);
  await extractZipForLegacyTest(zipPath, workDirectory);
  const tarPath = `${outputPath}.tar.gz`;
  await execFileAsync("tar", ["-czf", tarPath, "-C", workDirectory, ...entries]);
  await encryptBackupFile(tarPath, outputPath, key);
}

function createMutablePool(tableName, columns, initialRows) {
  const state = { rows: initialRows };
  const connection = {
    transactionRows: null,
    async query(sql) {
      if (sql.startsWith("SHOW FULL TABLES")) {
        return [[{ Tables_in_test: tableName, Table_type: "BASE TABLE" }], []];
      }
      if (sql.startsWith("SHOW CREATE TABLE")) {
        return [[{
          "Create Table": `CREATE TABLE \`${tableName}\` (${columns
            .map((column) => `\`${column.name}\` ${column.type} NULL`)
            .join(", ")})`,
        }], []];
      }
      if (sql.startsWith("SHOW COLUMNS")) {
        return [columns.map((column) => ({
          Field: column.name,
          Type: column.type,
        })), []];
      }
      const deleteMatch = sql.match(/^DELETE FROM `([^`]+)`$/);
      if (deleteMatch) {
        state.rows = [];
        return [[], []];
      }
      return [[], []];
    },
    async execute(sql, values = []) {
      if (sql.startsWith("SELECT * FROM")) {
        const selected = sql.includes("WHERE `company_id` = ?")
          ? state.rows.filter((row) => String(row.company_id) === String(values[0]))
          : state.rows;
        return [[...selected], []];
      }
      if (sql.startsWith("DELETE FROM") && sql.includes("`company_id` = ?")) {
        state.rows = state.rows.filter((row) => String(row.company_id) !== String(values[0]));
        return [[], []];
      }
      if (sql.startsWith("INSERT INTO")) {
        state.rows.push(Object.fromEntries(columns.map(({ name }, index) => [name, values[index]])));
        return [[], []];
      }
      throw new Error(`Unsupported execute: ${sql}`);
    },
    async beginTransaction() {
      this.transactionRows = structuredClone(state.rows);
    },
    async commit() {
      this.transactionRows = null;
    },
    async rollback() {
      state.rows = this.transactionRows;
      this.transactionRows = null;
    },
    release() {},
  };
  return { pool: { getConnection: async () => connection }, state };
}

const testTables = {
  companies: [
    { id: "firm-a", name: "Firma A", logo_asset_hash: null },
    { id: "firm-b", name: "Firma B", logo_asset_hash: null },
  ],
  documents: [
    { id: "doc-a", company_id: "firm-a", document_number: "A-1" },
    { id: "doc-b", company_id: "firm-b", document_number: "B-1" },
  ],
  document_items: [
    { id: 1, document_id: "doc-a", description: "Položka A" },
    { id: 2, document_id: "doc-b", description: "Položka B" },
  ],
  app_settings: [
    { setting_key: "/perCompany/firm-a/smtpPass", setting_value: "encrypted-a" },
    { setting_key: "/perCompany/firm-a/dateFormat", setting_value: "DD.MM.YYYY" },
    { setting_key: "/perCompany/firm-b/smtpPass", setting_value: "encrypted-b" },
    { setting_key: "/topBarColor", setting_value: "#123456" },
  ],
  clients: [{ id: "shared-client", name: "Zdieľaný klient" }],
  help_articles: [{ id: "custom-help", title: "Postup", body: "Doplnenie", is_builtin: 0 }],
};

const testColumns = {
  companies: [
    { name: "id", type: "varchar(64)" },
    { name: "name", type: "varchar(255)" },
    { name: "logo_asset_hash", type: "char(64)" },
  ],
  documents: [
    { name: "id", type: "char(36)" },
    { name: "company_id", type: "varchar(64)" },
    { name: "document_number", type: "varchar(80)" },
  ],
  document_items: [
    { name: "id", type: "bigint" },
    { name: "document_id", type: "char(36)" },
    { name: "description", type: "text" },
  ],
  app_settings: [
    { name: "setting_key", type: "varchar(191)" },
    { name: "setting_value", type: "json" },
  ],
  clients: [
    { name: "id", type: "varchar(64)" },
    { name: "name", type: "varchar(255)" },
  ],
  help_articles: [
    { name: "id", type: "varchar(64)" },
    { name: "title", type: "varchar(180)" },
    { name: "body", type: "text" },
    { name: "is_builtin", type: "tinyint" },
  ],
};
const backupEncryptionKey = "test-backup-encryption-key-with-at-least-32-characters";

async function extractBackupArchive(archivePath, destinationDirectory) {
  const payloadPath = path.join(destinationDirectory, "verified-payload.tar.gz");
  await decryptBackupFile(archivePath, payloadPath, backupEncryptionKey);
  return extractVerifiedArchive(payloadPath, destinationDirectory);
}

test("company backup includes only company records and linked document rows", async () => {
  const root = temporaryDirectory();
  try {
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(path.join(dataDirectory, "documents", "2025", "firm-a"), { recursive: true });
    fs.mkdirSync(path.join(dataDirectory, "documents", "2025", "firm-b"), { recursive: true });
    fs.mkdirSync(path.join(dataDirectory, "expense-attachments", "firm-a"), { recursive: true });
    fs.mkdirSync(path.join(dataDirectory, "expense-attachments", "firm-b"), { recursive: true });
    fs.writeFileSync(path.join(dataDirectory, "documents", "2025", "firm-a", "a.pdf"), "A");
    fs.writeFileSync(path.join(dataDirectory, "documents", "2025", "firm-b", "b.pdf"), "B");
    fs.writeFileSync(
      path.join(dataDirectory, "documents", "2025", "firm-a_CP-1.xml"),
      "<document><companyId>firm-a</companyId><jobName>Rekonštrukcia</jobName><pbsReportNumber>PBS 26/019</pbsReportNumber></document>",
    );
    fs.writeFileSync(path.join(dataDirectory, "expense-attachments", "firm-a", "receipt.pdf"), "A receipt");
    fs.writeFileSync(path.join(dataDirectory, "expense-attachments", "firm-b", "receipt.pdf"), "B receipt");
    fs.writeFileSync(path.join(dataDirectory, "counter.json"), JSON.stringify({
      "firm-a": { PP: 4 },
      "firm-b": { PP: 8 },
    }));

    const companyTables = {
      ...testTables,
      documents: [
        { ...testTables.documents[0], metadata: JSON.stringify({ jobName: "Rekonštrukcia" }) },
        testTables.documents[1],
      ],
    };
    const companyColumns = {
      ...testColumns,
      documents: [
        ...testColumns.documents,
        { name: "metadata", type: "json" },
      ],
    };
    const archivePath = path.join(root, "company.tar.gz");
    await createBackupArchive({
      pool: createMockPool(companyTables, companyColumns),
      dataDirectory,
      outputPath: archivePath,
      encryptionKey: backupEncryptionKey,
      scope: "COMPANY",
      companyId: "firm-a",
      includeCredentials: true,
    });
    const extractedDirectory = path.join(root, "extracted");
    fs.mkdirSync(extractedDirectory);
    const { manifest, database } = await extractBackupArchive(archivePath, extractedDirectory);

    assert.equal(manifest.scope, "COMPANY");
    assert.equal(database.documents.rows.length, 1);
    assert.equal(database.documents.rows[0].id, "doc-a");
    assert.deepEqual(JSON.parse(database.documents.rows[0].metadata), { jobName: "Rekonštrukcia" });
    const backedUpDocumentPath = path.join(
      extractedDirectory,
      "data",
      "documents",
      "2025",
      "firm-a_CP-1.xml",
    );
    assert.match(fs.readFileSync(backedUpDocumentPath, "utf8"), /<pbsReportNumber>PBS 26\/019<\/pbsReportNumber>/);
    assert.deepEqual(database.document_items.rows.map((row) => row.document_id), ["doc-a"]);
    assert.deepEqual(database.clients, undefined);
    assert.deepEqual(
      database.app_settings.rows.map((row) => row.setting_key),
      ["/perCompany/firm-a/smtpPass", "/perCompany/firm-a/dateFormat"],
    );
    assert.deepEqual(
      manifest.dataFiles.map((file) => file.path),
      [
        "data/counter.json",
        "data/documents/2025/firm-a_CP-1.xml",
        "data/documents/2025/firm-a/a.pdf",
        "data/expense-attachments/firm-a/receipt.pdf",
      ],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("full backup omits credentials unless explicitly selected and validates file hashes", async () => {
  const root = temporaryDirectory();
  try {
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(dataDirectory);
    fs.mkdirSync(path.join(dataDirectory, "empty-folder", "nested"), { recursive: true });
    fs.writeFileSync(path.join(dataDirectory, "record.txt"), "saved");
    fs.writeFileSync(path.join(dataDirectory, "settings.json"), '{"smtpPass":"legacy"}');
    fs.writeFileSync(path.join(dataDirectory, ".backup-cloud.json"), '{"refreshToken":"private"}');
    const archivePath = path.join(root, "full.tar.gz");
    await createBackupArchive({
      pool: createMockPool(testTables, testColumns),
      dataDirectory,
      outputPath: archivePath,
      encryptionKey: backupEncryptionKey,
      includeCredentials: false,
    });
    const verified = await verifyBackupArchive({
      archivePath,
      encryptionKey: backupEncryptionKey,
    });
    assert.equal(verified.manifest.scope, "FULL");
    assert.equal(verified.manifest.dataFiles.length, 1);
    assert.equal(verified.database.documents.rows.length, 2);
    assert.deepEqual(verified.database.help_articles.rows, testTables.help_articles);
    const extractedDirectory = path.join(root, "extracted");
    fs.mkdirSync(extractedDirectory);
    const { database, manifest } = await extractBackupArchive(archivePath, extractedDirectory);

    assert.equal(database.app_settings.rows.some((row) => row.setting_key.endsWith("smtpPass")), false);
    assert.equal(database.app_settings.rows.find((row) => row.setting_key === "/topBarColor").setting_value, "#123456");
    assert.deepEqual(manifest.dataFiles.map((file) => file.path), ["data/record.txt"]);
    assert.equal(fs.existsSync(path.join(extractedDirectory, "data", "settings.json")), false);
    assert.equal(fs.existsSync(path.join(extractedDirectory, "data", "empty-folder", "nested")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("data-volume planning splits large files and packs smaller files within the configured size", () => {
  const parts = planDataParts([
    { path: "large.pdf", size: 23 },
    { path: "small.pdf", size: 4 },
    { path: "empty.pdf", size: 0 },
  ], 10);

  assert.deepEqual(parts.map(({ size }) => size), [10, 10, 7]);
  assert.deepEqual(parts.slice(0, 3).flatMap(({ chunks }) => (
    chunks.filter(({ path: filePath }) => filePath === "large.pdf")
      .map(({ offset, size }) => [offset, size])
  )), [[0, 10], [10, 10], [20, 3]]);
  assert.equal(parts[2].chunks.some(({ path: filePath }) => filePath === "small.pdf"), true);
  assert.equal(parts[2].chunks.some(({ path: filePath }) => filePath === "empty.pdf"), true);
});

test("backup sets separate the database and restore all DATA volumes together", async () => {
  const root = temporaryDirectory();
  let backupSet;
  const partPaths = [];
  try {
    const dataDirectory = path.join(root, "data");
    const documentsDirectory = path.join(dataDirectory, "documents", "2026", "firm-a");
    fs.mkdirSync(documentsDirectory, { recursive: true });
    fs.mkdirSync(path.join(dataDirectory, "empty-folder", "nested"), { recursive: true });
    fs.writeFileSync(path.join(documentsDirectory, "invoice.pdf"), "invoice backup");
    fs.writeFileSync(path.join(dataDirectory, ".backup-cloud.json"), '{"tokens":"keep"}');
    const columns = [
      { name: "id", type: "varchar(64)" },
      { name: "company_id", type: "varchar(64)" },
    ];
    const { pool, state } = createMutablePool("documents", columns, [
      { id: "snapshot", company_id: "firm-a" },
    ]);
    backupSet = await createBackupSet({
      pool,
      dataDirectory,
    });
    assert.equal(backupSet.artifacts[0].component, "database");
    assert.equal(backupSet.artifacts[0].fileName.endsWith(".zip"), true);
    assert.equal(fs.readFileSync(backupSet.artifacts[0].path).subarray(0, 2).toString(), "PK");
    assert.match(
      backupSet.artifacts[0].fileName,
      /^fakturka-zaloha-kompletna-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}Z-[a-f0-9-]{36}-parts-0001-database\.zip$/i,
    );
    assert.equal(backupSet.dataParts.length, 1);

    for (const part of backupSet.dataParts) {
      const partPath = path.join(root, `part-${part.index}.zip`);
      await createBackupDataPart(backupSet, part.index, partPath);
      assert.equal(fs.readFileSync(partPath).subarray(0, 2).toString(), "PK");
      partPaths.push(partPath);
    }
    const verified = await verifyBackupSet({
      dataDirectory,
      databaseArchivePath: backupSet.artifacts[0].path,
      dataPartPaths: partPaths,
      encryptionKey: backupEncryptionKey,
    });
    assert.equal(verified.manifest.scope, "FULL");
    assert.equal(verified.manifest.dataFiles.length, 1);
    assert.equal(verified.database.documents.rows.length, 1);
    assert.deepEqual(state.rows, [{ id: "snapshot", company_id: "firm-a" }]);
    await assert.rejects(verifyBackupSet({
      dataDirectory,
      databaseArchivePath: backupSet.artifacts[0].path,
      dataPartPaths: [],
      encryptionKey: backupEncryptionKey,
    }), /všetky dátové časti/);
    await assert.rejects(
      restoreBackupSet({
        pool,
        dataDirectory,
        databaseArchivePath: backupSet.artifacts[0].path,
        dataPartPaths: [],
        encryptionKey: backupEncryptionKey,
        scope: "FULL",
      }),
      /všetky dátové časti/i,
    );

    state.rows = [{ id: "newer", company_id: "firm-b" }];
    fs.writeFileSync(path.join(documentsDirectory, "invoice.pdf"), "new version");
    fs.writeFileSync(path.join(dataDirectory, "new-file.txt"), "remove after restore");
    const result = await restoreBackupSet({
      pool,
      dataDirectory,
      databaseArchivePath: backupSet.artifacts[0].path,
      dataPartPaths: partPaths,
      encryptionKey: backupEncryptionKey,
      scope: "FULL",
    });

    assert.deepEqual(state.rows, [{ id: "snapshot", company_id: "firm-a" }]);
    assert.equal(
      fs.readFileSync(path.join(documentsDirectory, "invoice.pdf"), "utf8"),
      "invoice backup",
    );
    assert.equal(fs.existsSync(path.join(dataDirectory, "new-file.txt")), false);
    assert.equal(fs.existsSync(path.join(dataDirectory, "empty-folder", "nested")), true);
    assert.equal(fs.readFileSync(path.join(dataDirectory, ".backup-cloud.json"), "utf8"), '{"tokens":"keep"}');
    assert.deepEqual(result, { scope: "FULL" });

    const legacyDatabasePath = path.join(root, "legacy-database.fktdb");
    await encryptZipAsLegacyTar(
      backupSet.artifacts[0].path,
      path.join(root, "legacy-database"),
      ["manifest.json", "database.json"],
      legacyDatabasePath,
      backupEncryptionKey,
    );
    const legacyPartPaths = [];
    for (const [index, partPath] of partPaths.entries()) {
      const legacyPartPath = path.join(root, `legacy-part-${index + 1}.fktpart`);
      await encryptZipAsLegacyTar(
        partPath,
        path.join(root, `legacy-part-${index + 1}`),
        ["part-manifest.json", "payload"],
        legacyPartPath,
        backupEncryptionKey,
      );
      legacyPartPaths.push(legacyPartPath);
    }
    state.rows = [{ id: "newer", company_id: "firm-b" }];
    fs.writeFileSync(path.join(documentsDirectory, "invoice.pdf"), "newer version");
    const legacyResult = await restoreBackupSet({
      pool,
      dataDirectory,
      databaseArchivePath: legacyDatabasePath,
      dataPartPaths: legacyPartPaths,
      encryptionKey: backupEncryptionKey,
      scope: "FULL",
    });
    assert.deepEqual(state.rows, [{ id: "snapshot", company_id: "firm-a" }]);
    assert.equal(
      fs.readFileSync(path.join(documentsDirectory, "invoice.pdf"), "utf8"),
      "invoice backup",
    );
    assert.deepEqual(legacyResult, { scope: "FULL" });
  } finally {
    if (backupSet) fs.rmSync(backupSet.directory, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("company backup sets restore only the selected company's database rows and files", async () => {
  const root = temporaryDirectory();
  let backupSet;
  const partPaths = [];
  try {
    const dataDirectory = path.join(root, "data");
    const firmA = path.join(dataDirectory, "documents", "2026", "firm-a");
    const firmB = path.join(dataDirectory, "documents", "2026", "firm-b");
    fs.mkdirSync(firmA, { recursive: true });
    fs.mkdirSync(firmB, { recursive: true });
    fs.writeFileSync(path.join(firmA, "invoice.pdf"), "saved A");
    fs.writeFileSync(path.join(firmB, "invoice.pdf"), "saved B");
    const columns = [
      { name: "company_id", type: "varchar(64)" },
      { name: "remote_id", type: "varchar(128)" },
    ];
    const { pool, state } = createMutablePool("fakturuj_expenses", columns, [
      { company_id: "firm-a", remote_id: "saved-expense" },
      { company_id: "firm-b", remote_id: "other-expense" },
    ]);
    backupSet = await createBackupSet({
      pool,
      dataDirectory,
      scope: "COMPANY",
      companyId: "firm-a",
      companyName: "Firma A",
    });
    for (const part of backupSet.dataParts) {
      const partPath = path.join(root, `firm-a-part-${part.index}.zip`);
      await createBackupDataPart(backupSet, part.index, partPath);
      partPaths.push(partPath);
    }

    state.rows = [
      { company_id: "firm-a", remote_id: "newer-expense" },
      { company_id: "firm-b", remote_id: "other-expense" },
    ];
    fs.writeFileSync(path.join(firmA, "invoice.pdf"), "newer A");
    fs.writeFileSync(path.join(firmA, "new.pdf"), "remove A");
    await restoreBackupSet({
      pool,
      dataDirectory,
      databaseArchivePath: backupSet.artifacts[0].path,
      dataPartPaths: partPaths,
      encryptionKey: backupEncryptionKey,
      scope: "COMPANY",
      companyId: "firm-a",
    });

    assert.deepEqual(state.rows, [
      { company_id: "firm-b", remote_id: "other-expense" },
      { company_id: "firm-a", remote_id: "saved-expense" },
    ]);
    assert.equal(fs.readFileSync(path.join(firmA, "invoice.pdf"), "utf8"), "saved A");
    assert.equal(fs.existsSync(path.join(firmA, "new.pdf")), false);
    assert.equal(fs.readFileSync(path.join(firmB, "invoice.pdf"), "utf8"), "saved B");
  } finally {
    if (backupSet) fs.rmSync(backupSet.directory, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("backup paths reject traversal and binary columns round-trip", () => {
  assert.equal(safeArchivePath("data/documents/invoice.pdf"), true);
  assert.equal(safeArchivePath("../outside"), false);
  assert.equal(safeArchivePath("/absolute"), false);
  assert.throws(() => validateManifest({
    format: "fakturka-backup",
    version: 1,
    scope: "FULL",
    dataRoot: "data",
    databaseSize: 1,
    dataSize: 1,
    dataFiles: [{ path: "data/../secret", size: 1, sha256: "a".repeat(64) }],
  }), /neplatný záznam súboru/i);
  const encoded = prepareJsonValue({
    tables: {
      help_articles: [{ id: "help", image_data: Buffer.from("photo"), image_mime_type: "image/jpeg" }],
      help_gallery_images: [{ id: "gallery", image_data: Buffer.from("gallery photo"), image_mime_type: "image/png" }],
    },
  });
  const decoded = JSON.parse(JSON.stringify(encoded), decodeJsonValue);
  assert.deepEqual(decoded.tables.help_articles[0].image_data, Buffer.from("photo"));
  assert.equal(decoded.tables.help_articles[0].image_mime_type, "image/jpeg");
  assert.deepEqual(decoded.tables.help_gallery_images[0].image_data, Buffer.from("gallery photo"));
});

test("encrypted backup rejects a wrong key and altered ciphertext", async () => {
  const root = temporaryDirectory();
  try {
    const sourcePath = path.join(root, "plain.txt");
    const encryptedPath = path.join(root, "encrypted.fktbackup");
    const restoredPath = path.join(root, "restored.txt");
    fs.writeFileSync(sourcePath, "private backup content");
    await encryptBackupFile(sourcePath, encryptedPath, backupEncryptionKey);
    await assert.rejects(
      decryptBackupFile(encryptedPath, restoredPath, "wrong-key-that-is-still-32-characters"),
      /dešifrovať/i,
    );
    const encrypted = fs.readFileSync(encryptedPath);
    encrypted[encrypted.length - 18] ^= 1;
    fs.writeFileSync(encryptedPath, encrypted);
    await assert.rejects(
      decryptBackupFile(encryptedPath, restoredPath, backupEncryptionKey),
      /dešifrovať/i,
    );
    assert.equal(fs.existsSync(restoredPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("full restore replaces database rows with foreign-key checks disabled", async () => {
  const statements = [];
  const connection = {
    async query(sql) {
      statements.push(sql);
      if (sql.startsWith("SHOW FULL TABLES")) {
        return [[{ Tables_in_test: "documents", Table_type: "BASE TABLE" }], []];
      }
      return [[], []];
    },
    async execute(sql, values) {
      statements.push({ sql, values });
      return [[], []];
    },
    async beginTransaction() { statements.push("BEGIN"); },
    async commit() { statements.push("COMMIT"); },
    async rollback() { statements.push("ROLLBACK"); },
  };
  await restoreFullDatabase(connection, {
    documents: {
      createSql: "CREATE TABLE `documents` (`id` char(36) NOT NULL)",
      columns: [{ name: "id", type: "char(36)" }],
      rows: [{ id: "restored-document" }],
    },
  });

  assert.ok(statements.includes("SET FOREIGN_KEY_CHECKS = 0"));
  assert.ok(statements.includes("DELETE FROM `documents`"));
  assert.ok(statements.includes("COMMIT"));
  assert.equal(statements.some((entry) => typeof entry === "object"
    && entry.sql.startsWith("INSERT INTO `documents`")
    && entry.values[0] === "restored-document"), true);
  assert.ok(statements.includes("SET FOREIGN_KEY_CHECKS = 1"));
});

test("full restore encodes scalar and object values as valid JSON for JSON columns", async () => {
  const statements = [];
  const connection = {
    async query(sql) {
      statements.push(sql);
      if (sql.startsWith("SHOW FULL TABLES")) {
        return [[{ Tables_in_test: "app_settings", Table_type: "BASE TABLE" }], []];
      }
      return [[], []];
    },
    async execute(sql, values) {
      statements.push({ sql, values });
      return [[], []];
    },
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
  };
  await restoreFullDatabase(connection, {
    app_settings: {
      createSql: "CREATE TABLE `app_settings` (`setting_key` varchar(191), `setting_value` longtext CHECK (json_valid(`setting_value`)))",
      columns: [
        { name: "setting_key", type: "varchar(191)" },
        { name: "setting_value", type: "longtext" },
      ],
      rows: [
        { setting_key: "/dateFormat", setting_value: "DD.MM.YYYY" },
        { setting_key: "/theme", setting_value: { color: "#123456" } },
        { setting_key: "/optional", setting_value: null },
      ],
    },
  });

  const insertedValues = statements
    .filter((statement) => typeof statement === "object"
      && statement.sql.startsWith("INSERT INTO `app_settings`"))
    .map(({ values }) => values[1]);
  assert.deepEqual(insertedValues, [
    '"DD.MM.YYYY"',
    '{"color":"#123456"}',
    "null",
  ]);
});

test("company restore leaves shared client records and settings untouched", async () => {
  const statements = [];
  const tableNames = ["companies", "documents", "document_items", "app_settings", "clients"];
  const connection = {
    async query(sql) {
      statements.push(sql);
      if (sql.startsWith("SHOW FULL TABLES")) {
        return [tableNames.map((name) => ({
          Tables_in_test: name,
          Table_type: "BASE TABLE",
        })), []];
      }
      return [[], []];
    },
    async execute(sql, values = []) {
      statements.push({ sql, values });
      if (sql === "SELECT id FROM `documents` WHERE `company_id` = ?") {
        return [[{ id: "old-document" }], []];
      }
      return [[], []];
    },
    async beginTransaction() { statements.push("BEGIN"); },
    async commit() { statements.push("COMMIT"); },
    async rollback() { statements.push("ROLLBACK"); },
  };
  await restoreCompanyDatabase(connection, {
    companies: {
      createSql: "CREATE TABLE `companies` (`id` varchar(64) NOT NULL)",
      columns: [{ name: "id", type: "varchar(64)" }],
      rows: [{ id: "firm-a" }],
    },
    documents: {
      createSql: "CREATE TABLE `documents` (`id` char(36), `company_id` varchar(64))",
      columns: [
        { name: "id", type: "char(36)" },
        { name: "company_id", type: "varchar(64)" },
      ],
      rows: [{ id: "new-document", company_id: "firm-a" }],
    },
    document_items: {
      createSql: "CREATE TABLE `document_items` (`id` int, `document_id` char(36))",
      columns: [
        { name: "id", type: "int" },
        { name: "document_id", type: "char(36)" },
      ],
      rows: [{ id: 1, document_id: "new-document" }],
    },
    app_settings: {
      createSql: "CREATE TABLE `app_settings` (`setting_key` varchar(191), `setting_value` json)",
      columns: [
        { name: "setting_key", type: "varchar(191)" },
        { name: "setting_value", type: "json" },
      ],
      rows: [{ setting_key: "/perCompany/firm-a/dateFormat", setting_value: "DD.MM.YYYY" }],
    },
  }, "firm-a");

  assert.equal(statements.some((entry) => typeof entry === "object"
    && entry.sql === "DELETE FROM `clients`"), false);
  assert.equal(statements.some((entry) => typeof entry === "object"
    && entry.sql.includes("LEFT(`setting_key`")
    && entry.values[0] === "/perCompany/firm-a/"), true);
  assert.equal(statements.some((entry) => typeof entry === "object"
    && entry.sql.startsWith("DELETE FROM `document_items`")
    && entry.values.includes("old-document")), true);
  assert.ok(statements.includes("COMMIT"));
});

test("full archive restore rolls the database and data directory back to the snapshot", async () => {
  const root = temporaryDirectory();
  try {
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(path.join(dataDirectory, "documents"), { recursive: true });
    fs.writeFileSync(path.join(dataDirectory, "documents", "saved.txt"), "from backup");
    fs.writeFileSync(path.join(dataDirectory, ".backup-cloud.json"), '{"tokens":"keep"}');
    const columns = [
      { name: "id", type: "varchar(64)" },
      { name: "company_id", type: "varchar(64)" },
    ];
    const { pool, state } = createMutablePool("documents", columns, [
      { id: "snapshot", company_id: "firm-a" },
    ]);
    const archivePath = path.join(root, "restore.tar.gz");
    await createBackupArchive({
      pool,
      dataDirectory,
      outputPath: archivePath,
      encryptionKey: backupEncryptionKey,
      includeCredentials: true,
    });

    state.rows = [{ id: "newer", company_id: "firm-b" }];
    fs.writeFileSync(path.join(dataDirectory, "documents", "saved.txt"), "newer");
    fs.writeFileSync(path.join(dataDirectory, "documents", "new-file.txt"), "remove");
    const result = await restoreBackupArchive({
      pool,
      dataDirectory,
      archivePath,
      encryptionKey: backupEncryptionKey,
      scope: "FULL",
    });

    assert.deepEqual(state.rows, [{ id: "snapshot", company_id: "firm-a" }]);
    assert.equal(fs.readFileSync(path.join(dataDirectory, "documents", "saved.txt"), "utf8"), "from backup");
    assert.equal(fs.existsSync(path.join(dataDirectory, "documents", "new-file.txt")), false);
    assert.equal(fs.readFileSync(path.join(dataDirectory, ".backup-cloud.json"), "utf8"), '{"tokens":"keep"}');
    assert.deepEqual(result, { scope: "FULL" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("company restore replaces that company's files and keeps other companies untouched", async () => {
  const root = temporaryDirectory();
  try {
    const dataDirectory = path.join(root, "data");
    const firmA = path.join(dataDirectory, "documents", "2025", "firm-a");
    const firmB = path.join(dataDirectory, "documents", "2025", "firm-b");
    fs.mkdirSync(firmA, { recursive: true });
    fs.mkdirSync(firmB, { recursive: true });
    fs.writeFileSync(path.join(firmA, "invoice.pdf"), "saved A");
    fs.writeFileSync(path.join(firmB, "invoice.pdf"), "saved B");
    fs.writeFileSync(path.join(dataDirectory, "counter.json"), JSON.stringify({
      "firm-a": { PP: 3 },
      "firm-b": { PP: 9 },
    }));
    const columns = [
      { name: "company_id", type: "varchar(64)" },
      { name: "remote_id", type: "varchar(128)" },
    ];
    const { pool, state } = createMutablePool("fakturuj_expenses", columns, [
      { company_id: "firm-a", remote_id: "saved-expense" },
      { company_id: "firm-b", remote_id: "other-expense" },
    ]);
    const archivePath = path.join(root, "firm-a.tar.gz");
    await createBackupArchive({
      pool,
      dataDirectory,
      outputPath: archivePath,
      encryptionKey: backupEncryptionKey,
      scope: "COMPANY",
      companyId: "firm-a",
    });

    state.rows = [
      { company_id: "firm-a", remote_id: "newer-expense" },
      { company_id: "firm-b", remote_id: "other-expense" },
    ];
    fs.writeFileSync(path.join(firmA, "invoice.pdf"), "newer A");
    fs.writeFileSync(path.join(firmA, "new.pdf"), "remove A");
    fs.writeFileSync(path.join(dataDirectory, "counter.json"), JSON.stringify({
      "firm-a": { PP: 99 },
      "firm-b": { PP: 9 },
    }));
    const result = await restoreBackupArchive({
      pool,
      dataDirectory,
      archivePath,
      encryptionKey: backupEncryptionKey,
      scope: "COMPANY",
      companyId: "firm-a",
    });

    assert.deepEqual(state.rows, [
      { company_id: "firm-b", remote_id: "other-expense" },
      { company_id: "firm-a", remote_id: "saved-expense" },
    ]);
    assert.equal(fs.readFileSync(path.join(firmA, "invoice.pdf"), "utf8"), "saved A");
    assert.equal(fs.existsSync(path.join(firmA, "new.pdf")), false);
    assert.equal(fs.readFileSync(path.join(firmB, "invoice.pdf"), "utf8"), "saved B");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDirectory, "counter.json"), "utf8")), {
      "firm-a": { PP: 3 },
      "firm-b": { PP: 9 },
    });
    assert.deepEqual(result, { scope: "COMPANY", companyId: "firm-a" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
