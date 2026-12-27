const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const crc32 = require("buffer-crc32");
const yauzl = require("yauzl");
const yazl = require("yazl");
const {
  copyCompanyData,
  createDatabaseSnapshot,
  decodeJsonValue,
  decryptBackupFile,
  prepareJsonValue,
  restoreCompanyDatabase,
  restoreCompanyFiles,
  restoreFullDatabase,
  safeArchivePath,
  validateDatabaseSnapshot,
} = require("./backupService");

const execFileAsync = promisify(execFile);
const SET_FORMAT = "fakturka-backup-set";
const SET_VERSION = 1;
const DATA_PART_PAYLOAD_LIMIT = 900 * 1024 * 1024;
const MAX_ARTIFACT_SIZE = 1024 * 1024 * 1024;
const MAX_DATA_SIZE = 100 * 1024 * 1024 * 1024;
const MAX_DATABASE_SIZE = 1024 * 1024 * 1024;
const MAX_MANIFEST_SIZE = 50 * 1024 * 1024;
const MAX_PART_MANIFEST_SIZE = 20 * 1024 * 1024;

function safeCompanySegment(value) {
  return String(value)
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120) || "unknown";
}

function backupNamePrefix(scope, companyId, createdAt) {
  const scopePrefix = scope === "COMPANY"
    ? `fakturka-zaloha-firma-${safeCompanySegment(companyId)}`
    : "fakturka-zaloha-kompletna";
  const timestamp = new Date(createdAt)
    .toISOString()
    .slice(0, 19)
    .replace("T", "_")
    .replace(/:/g, "-");
  return `${scopePrefix}-${timestamp}Z`;
}

function listFilesAndDirectories(directory, relativeDirectory = "") {
  const files = [];
  const directories = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Záloha nepodporuje symbolické odkazy: ${relativePath}`);
    }
    if (entry.isDirectory()) {
      directories.push(relativePath);
      const nested = listFilesAndDirectories(absolutePath, relativePath);
      files.push(...nested.files);
      directories.push(...nested.directories);
    } else if (entry.isFile()) {
      files.push({
        absolutePath,
        path: relativePath,
        size: fs.statSync(absolutePath).size,
      });
    } else {
      throw new Error(`Záloha narazila na nepodporovanú položku: ${relativePath}`);
    }
  }
  return { files, directories };
}

function belongsToCompany(relativePath, companyId, sourceDataDirectory) {
  const [archiveName, ...segments] = relativePath.split("/");
  const safeId = safeCompanySegment(companyId);
  if (archiveName === "documents") {
    if (segments.length >= 3 && segments[1] === safeId) return true;
    if (segments.length <= 2 && path.extname(relativePath).toLowerCase() === ".xml") {
      const escapedId = String(companyId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const content = fs.readFileSync(
        path.join(sourceDataDirectory, ...relativePath.split("/")),
        "utf8",
      );
      return new RegExp(`<companyId>\\s*${escapedId}\\s*</companyId>`, "i").test(content);
    }
    return false;
  }
  return archiveName === "expense-attachments" && segments[0] === safeId;
}

function addParentDirectories(relativePath, directories) {
  const segments = relativePath.split("/");
  for (let index = 1; index < segments.length; index += 1) {
    directories.add(segments.slice(0, index).join("/"));
  }
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function hashFileRange(filePath, start, size) {
  if (size === 0) return crypto.createHash("sha256").digest("hex");
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath, { start, end: start + size - 1 })) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function planDataParts(files, payloadLimit = DATA_PART_PAYLOAD_LIMIT) {
  if (!Number.isSafeInteger(payloadLimit) || payloadLimit < 1) {
    throw new Error("Veľkosť dátovej časti musí byť kladné celé číslo.");
  }
  const parts = [];
  let currentPart = null;
  const addChunk = (file, offset, size) => {
    if (!currentPart || currentPart.size + size > payloadLimit) {
      currentPart = { index: parts.length + 1, size: 0, chunks: [] };
      parts.push(currentPart);
    }
    const payloadPath = `payload/${String(currentPart.chunks.length + 1).padStart(8, "0")}.bin`;
    currentPart.chunks.push({
      path: file.path,
      offset,
      size,
      payloadPath,
    });
    currentPart.size += size;
  };

  for (const file of files) {
    if (file.size === 0) {
      addChunk(file, 0, 0);
      continue;
    }
    for (let offset = 0; offset < file.size;) {
      const size = Math.min(payloadLimit, file.size - offset);
      addChunk(file, offset, size);
      offset += size;
    }
  }
  return parts;
}

async function runTar(args) {
  try {
    await execFileAsync("tar", args, { maxBuffer: 20 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`Práca s archívom zálohy zlyhala: ${error.stderr?.trim() || error.message}`);
  }
}

async function createZipArchive(outputPath, files) {
  const zipFile = new yazl.ZipFile();
  const output = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
  let outputCreated = false;
  output.once("open", () => {
    outputCreated = true;
  });
  zipFile.on("error", (error) => zipFile.outputStream.destroy(error));
  const writing = pipeline(zipFile.outputStream, output);
  try {
    for (const file of files) {
      const options = { compress: file.compress !== false };
      if (options.compress) options.compressionLevel = 1;
      zipFile.addFile(file.sourcePath, file.archivePath, options);
    }
    zipFile.end();
    await writing;
  } catch (error) {
    zipFile.outputStream.destroy();
    await writing.catch(() => {});
    if (outputCreated) fs.rmSync(outputPath, { force: true });
    throw error;
  }
}

async function openZipArchive(archivePath, maxExpandedSize) {
  if (fs.statSync(archivePath).size > MAX_ARTIFACT_SIZE) {
    throw new Error("ZIP súbor prekračuje limit 1 GB.");
  }
  const zipFile = await yauzl.openPromise(archivePath, {
    autoClose: false,
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: true,
  });
  const entries = new Map();
  let expandedSize = 0;
  try {
    for await (const entry of zipFile.eachEntry()) {
      const fileType = ((entry.externalFileAttributes >>> 16) & 0xffff) & 0o170000;
      if (!safeArchivePath(entry.fileName)
        || entry.fileName.endsWith("/")
        || entries.has(entry.fileName)
        || fileType === 0o040000
        || fileType === 0o120000) {
        throw new Error("ZIP archív obsahuje nebezpečnú alebo duplicitnú cestu.");
      }
      if (entry.isEncrypted() || !entry.canDecodeFileData()) {
        throw new Error("ZIP archív používa šifrovanie alebo nepodporovanú kompresiu.");
      }
      if (!Number.isSafeInteger(entry.uncompressedSize)
        || entry.uncompressedSize < 0
        || entry.uncompressedSize > maxExpandedSize - expandedSize) {
        throw new Error("ZIP archív prekračuje povolenú rozbalenú veľkosť.");
      }
      expandedSize += entry.uncompressedSize;
      entries.set(entry.fileName, entry);
    }
    return { zipFile, entries };
  } catch (error) {
    zipFile.close();
    throw error;
  }
}

function closeZipArchive(zipFile) {
  if (zipFile.isOpen) zipFile.close();
}

async function readZipEntryBuffer(zipFile, entry, maxSize) {
  if (!entry || entry.uncompressedSize > maxSize) {
    throw new Error("ZIP archív obsahuje súbor s nepovolenou veľkosťou.");
  }
  const stream = await zipFile.openReadStreamPromise(entry);
  const chunks = [];
  let size = 0;
  let checksum = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxSize) throw new Error("Súbor v ZIP archíve prekračuje povolenú veľkosť.");
    checksum = crc32.unsigned(chunk, checksum);
    chunks.push(chunk);
  }
  if (size !== entry.uncompressedSize || checksum !== entry.crc32) {
    throw new Error("Kontrolný súčet alebo veľkosť súboru v ZIP archíve nesúhlasí.");
  }
  return Buffer.concat(chunks, size);
}

async function streamZipEntry(zipFile, entry, destinationPath, {
  expectedSize,
  maxSize,
  flags = "wx",
  start,
}) {
  if (!entry || entry.uncompressedSize > maxSize
    || (expectedSize != null && entry.uncompressedSize !== expectedSize)) {
    throw new Error("Veľkosť súboru v ZIP archíve nesúhlasí s manifestom.");
  }
  let size = 0;
  let checksum = 0;
  const sizeLimiter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > maxSize || (expectedSize != null && size > expectedSize)) {
        callback(new Error("Rozbalený súbor v ZIP archíve prekračuje povolenú veľkosť."));
        return;
      }
      checksum = crc32.unsigned(chunk, checksum);
      callback(null, chunk);
    },
  });
  const outputOptions = { flags, mode: 0o600 };
  if (start != null) outputOptions.start = start;
  try {
    await pipeline(
      await zipFile.openReadStreamPromise(entry),
      sizeLimiter,
      fs.createWriteStream(destinationPath, outputOptions),
    );
    if ((expectedSize != null && size !== expectedSize) || checksum !== entry.crc32) {
      throw new Error("Kontrolný súčet alebo veľkosť súboru v ZIP archíve nesúhlasí.");
    }
  } catch (error) {
    if (flags === "wx") fs.rmSync(destinationPath, { force: true });
    throw error;
  }
}

function isZipArchive(archivePath) {
  const descriptor = fs.openSync(archivePath, "r");
  const signature = Buffer.alloc(4);
  try {
    return fs.readSync(descriptor, signature, 0, signature.length, 0) === signature.length
      && signature[0] === 0x50
      && signature[1] === 0x4b
      && signature[2] === 0x03
      && signature[3] === 0x04;
  } finally {
    fs.closeSync(descriptor);
  }
}

async function writeFileRange(sourcePath, destinationPath, start, size) {
  if (size === 0) {
    fs.closeSync(fs.openSync(destinationPath, "w", 0o600));
    return;
  }
  await pipeline(
    fs.createReadStream(sourcePath, { start, end: start + size - 1 }),
    fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
  );
}

async function createBackupSet({
  pool,
  dataDirectory,
  scope = "FULL",
  companyId = null,
  companyName = null,
  includeCredentials = false,
}) {
  if (!pool || !dataDirectory) throw new Error("Na vytvorenie zálohy chýbajú povinné nastavenia.");
  if (!["FULL", "COMPANY"].includes(scope)) throw new Error("Neznámy rozsah zálohy.");
  if (scope === "COMPANY" && !String(companyId || "").trim()) {
    throw new Error("Pre firemnú zálohu vyberte firmu.");
  }

  const setDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-backup-set-"));
  try {
    const sourceDataDirectory = fs.realpathSync(dataDirectory);
    const { files: allSourceFiles, directories: allDirectories } = listFilesAndDirectories(
      sourceDataDirectory,
    );
    allSourceFiles.sort((left, right) => left.path.localeCompare(right.path));
    allDirectories.sort();
    const excluded = scope === "FULL"
      ? new Set([".backup-cloud.json", "settings.json"])
      : new Set();
    let sourceFiles = allSourceFiles;
    let directories = allDirectories;
    if (scope === "COMPANY") {
      const companyDirectories = new Set();
      sourceFiles = allSourceFiles.filter((file) => file.path === "counter.json"
        || belongsToCompany(file.path, String(companyId), sourceDataDirectory));
      sourceFiles = sourceFiles.filter((file) => {
        if (file.path !== "counter.json") return true;
        const counters = JSON.parse(fs.readFileSync(file.absolutePath, "utf8"));
        const companyCounters = counters?.[String(companyId)];
        if (!companyCounters || typeof companyCounters !== "object") return false;
        const counterPath = path.join(setDirectory, "counter.json");
        fs.writeFileSync(counterPath, JSON.stringify({
          [String(companyId)]: companyCounters,
        }, null, 2), { flag: "wx" });
        file.absolutePath = counterPath;
        file.size = fs.statSync(counterPath).size;
        return true;
      });
      for (const file of sourceFiles) addParentDirectories(file.path, companyDirectories);
      for (const directory of allDirectories) {
        if (directory.startsWith("documents/")) {
          const segments = directory.slice("documents/".length).split("/");
          if (segments.length >= 2 && segments[1] === safeCompanySegment(companyId)) {
            addParentDirectories(directory, companyDirectories);
            companyDirectories.add(directory);
          }
        } else if (directory.split("/")[0] === "expense-attachments"
          && directory.split("/")[1] === safeCompanySegment(companyId)) {
          addParentDirectories(directory, companyDirectories);
          companyDirectories.add(directory);
        }
      }
      sourceFiles.sort((left, right) => left.path.localeCompare(right.path));
      directories = [...companyDirectories].sort();
    }

    const dataFiles = [];
    for (const file of sourceFiles) {
      if (excluded.has(file.path)) continue;
      dataFiles.push({
        path: file.path,
        size: file.size,
        sha256: await hashFile(file.absolutePath),
        sourcePath: file.absolutePath,
      });
    }
    const dataSize = dataFiles.reduce((total, file) => total + file.size, 0);
    if (!Number.isSafeInteger(dataSize) || dataSize > MAX_DATA_SIZE) {
      throw new Error("Dátový priečinok prekračuje podporovaný limit 100 GB.");
    }

    const dataParts = planDataParts(dataFiles);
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
    const databaseJson = JSON.stringify(prepareJsonValue(database));
    const databaseBuffer = Buffer.from(databaseJson);
    if (databaseBuffer.length > MAX_DATABASE_SIZE) {
      throw new Error("Databázová záloha prekračuje podporovaný limit 1 GB.");
    }

    const backupId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const namePrefix = backupNamePrefix(scope, companyId, createdAt);
    const manifest = {
      format: SET_FORMAT,
      version: SET_VERSION,
      component: "database",
      backupId,
      createdAt,
      scope,
      companyId: scope === "COMPANY" ? String(companyId) : null,
      companyName: scope === "COMPANY" ? String(companyName || companyId) : null,
      includeCredentials: Boolean(includeCredentials),
      databaseSize: databaseBuffer.length,
      databaseSha256: crypto.createHash("sha256").update(databaseBuffer).digest("hex"),
      dataRoot: "data",
      dataFiles: dataFiles.map(({ path: filePath, size, sha256 }) => ({
        path: filePath,
        size,
        sha256,
      })),
      dataDirectories: directories,
      dataSize,
      dataParts: dataParts.map((part) => ({
        index: part.index,
        size: part.size,
        chunks: part.chunks,
        fileName: `${namePrefix}-${backupId}-data-${String(part.index).padStart(4, "0")}-of-${String(dataParts.length).padStart(4, "0")}.zip`,
      })),
    };
    const manifestJson = JSON.stringify(manifest);
    if (Buffer.byteLength(manifestJson) > MAX_MANIFEST_SIZE) {
      throw new Error("Záložný manifest prekračuje podporovanú veľkosť 50 MB.");
    }

    const databaseDirectory = path.join(setDirectory, "database");
    fs.mkdirSync(databaseDirectory);
    const manifestPath = path.join(databaseDirectory, "manifest.json");
    const databaseSnapshotPath = path.join(databaseDirectory, "database.json");
    fs.writeFileSync(manifestPath, manifestJson, { flag: "wx" });
    fs.writeFileSync(databaseSnapshotPath, databaseJson, { flag: "wx" });
    const databaseFileName = `${namePrefix}-${backupId}-parts-${String(dataParts.length).padStart(4, "0")}-database.zip`;
    const databasePath = path.join(setDirectory, databaseFileName);
    await createZipArchive(databasePath, [
      { sourcePath: manifestPath, archivePath: "manifest.json" },
      { sourcePath: databaseSnapshotPath, archivePath: "database.json" },
    ]);
    if (fs.statSync(databasePath).size > MAX_ARTIFACT_SIZE) {
      throw new Error("Databázový archív prekračuje limit 1 GB.");
    }

    return {
      backupId,
      createdAt,
      scope,
      companyId: scope === "COMPANY" ? String(companyId) : null,
      namePrefix,
      directory: setDirectory,
      dataFiles,
      dataParts,
      dataDirectories: directories,
      manifest,
      artifacts: [
        {
          component: "database",
          fileName: databaseFileName,
          path: databasePath,
          size: fs.statSync(databasePath).size,
        },
        ...dataParts.map((part) => ({
          component: "data",
          index: part.index,
          fileName: manifest.dataParts[part.index - 1].fileName,
          size: null,
        })),
      ],
    };
  } catch (error) {
    fs.rmSync(setDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function createBackupDataPart(set, partIndex, outputPath) {
  const part = set.dataParts.find(({ index }) => index === Number(partIndex));
  if (!part) throw new Error("Dátová časť zálohy sa nenašla.");
  const workDirectory = fs.mkdtempSync(path.join(set.directory, `part-${part.index}-`));
  const payloadDirectory = path.join(workDirectory, "payload");
  fs.mkdirSync(payloadDirectory);
  try {
    const chunks = [];
    const zipEntries = [];
    for (const chunk of part.chunks) {
      const file = set.dataFiles.find(({ path: filePath }) => filePath === chunk.path);
      if (!file) throw new Error("Plán dátovej časti odkazuje na neznámy súbor.");
      const payloadName = path.basename(chunk.payloadPath);
      const payloadPath = path.join(payloadDirectory, payloadName);
      if (chunk.offset === 0 && chunk.size === file.size) {
        zipEntries.push({
          sourcePath: file.sourcePath,
          archivePath: chunk.payloadPath,
          compress: false,
        });
      } else {
        await writeFileRange(file.sourcePath, payloadPath, chunk.offset, chunk.size);
        zipEntries.push({
          sourcePath: payloadPath,
          archivePath: chunk.payloadPath,
          compress: false,
        });
      }
      chunks.push({
        path: chunk.path,
        offset: chunk.offset,
        size: chunk.size,
        payloadPath: chunk.payloadPath,
      });
    }
    const partManifest = {
      format: SET_FORMAT,
      version: SET_VERSION,
      component: "data",
      backupId: set.backupId,
      scope: set.scope,
      companyId: set.companyId,
      index: part.index,
      count: set.dataParts.length,
      chunks,
    };
    fs.writeFileSync(
      path.join(workDirectory, "part-manifest.json"),
      JSON.stringify(partManifest),
      { flag: "wx" },
    );
    zipEntries.unshift({
      sourcePath: path.join(workDirectory, "part-manifest.json"),
      archivePath: "part-manifest.json",
    });
    await createZipArchive(outputPath, zipEntries);
    const artifactSize = fs.statSync(outputPath).size;
    if (artifactSize > MAX_ARTIFACT_SIZE) {
      throw new Error("Dátová časť zálohy prekračuje limit 1 GB.");
    }
    return {
      component: "data",
      index: part.index,
      fileName: set.manifest.dataParts[part.index - 1].fileName,
      path: outputPath,
      size: artifactSize,
    };
  } catch (error) {
    fs.rmSync(outputPath, { force: true });
    throw error;
  } finally {
    fs.rmSync(workDirectory, { recursive: true, force: true });
  }
}

async function listSafeTarEntries(tarPath) {
  const { stdout: listing } = await execFileAsync("tar", ["-tzf", tarPath], {
    maxBuffer: 20 * 1024 * 1024,
  });
  const entries = listing.split(/\r?\n/).filter(Boolean).map((entry) => entry.replace(/\/$/, ""));
  if (entries.some((entry) => !safeArchivePath(entry))) {
    throw new Error("Archív obsahuje nebezpečnú cestu.");
  }
  if (new Set(entries).size !== entries.length) {
    throw new Error("Archív obsahuje duplicitnú cestu.");
  }
  const { stdout: verboseListing } = await execFileAsync("tar", ["-tvzf", tarPath], {
    maxBuffer: 20 * 1024 * 1024,
  });
  const verboseEntries = verboseListing.split(/\r?\n/).filter(Boolean);
  if (verboseEntries.length !== entries.length
    || verboseEntries.some((entry) => !["-", "d"].includes(entry[0]))) {
    throw new Error("Archív môže obsahovať iba bežné súbory a priečinky.");
  }
  return { entries, verboseEntries };
}

async function readTarJson(tarPath, entryName, maxBuffer = MAX_MANIFEST_SIZE) {
  const result = await execFileAsync("tar", ["-xOzf", tarPath, entryName], { maxBuffer });
  return JSON.parse(result.stdout);
}

function validateSetManifest(manifest) {
  if (!manifest || manifest.format !== SET_FORMAT || manifest.version !== SET_VERSION
    || manifest.component !== "database"
    || !/^[a-f0-9-]{36}$/i.test(manifest.backupId || "")
    || !["FULL", "COMPANY"].includes(manifest.scope)
    || (manifest.scope === "COMPANY" && !String(manifest.companyId || "").trim())
    || manifest.dataRoot !== "data"
    || !Array.isArray(manifest.dataFiles)
    || !Array.isArray(manifest.dataDirectories)
    || !Array.isArray(manifest.dataParts)) {
    throw new Error("Databázová záloha obsahuje neplatný manifest.");
  }
  if (!Number.isSafeInteger(manifest.databaseSize) || manifest.databaseSize < 0
    || !/^[a-f0-9]{64}$/i.test(manifest.databaseSha256 || "")
    || !Number.isSafeInteger(manifest.dataSize)
    || manifest.dataSize < 0
    || manifest.dataSize > MAX_DATA_SIZE
    || manifest.dataParts.length > Math.ceil(MAX_DATA_SIZE / DATA_PART_PAYLOAD_LIMIT)) {
    throw new Error("Záložný manifest obsahuje neplatné veľkosti.");
  }
  const files = new Map();
  let totalDataSize = 0;
  for (const file of manifest.dataFiles) {
    if (!file || typeof file.path !== "string" || !safeArchivePath(file.path) || file.path.includes("/")
      && file.path.split("/").some((segment) => !segment || segment === "." || segment === "..")
      || !Number.isSafeInteger(file.size) || file.size < 0
      || !/^[a-f0-9]{64}$/i.test(file.sha256 || "")
      || files.has(file.path)) {
      throw new Error("Záložný manifest obsahuje neplatný zoznam súborov.");
    }
    files.set(file.path, file);
    totalDataSize += file.size;
  }
  if (totalDataSize !== manifest.dataSize) {
    throw new Error("Súčet veľkostí dátových súborov nesúhlasí.");
  }
  const directories = new Set();
  for (const directory of manifest.dataDirectories) {
    if (typeof directory !== "string" || !safeArchivePath(directory)
      || directory.split("/").some((segment) => !segment || segment === "." || segment === "..")
      || directories.has(directory)) {
      throw new Error("Záložný manifest obsahuje neplatný priečinok.");
    }
    directories.add(directory);
  }
  for (const filePath of files.keys()) {
    if (directories.has(filePath)) {
      throw new Error("Záložný manifest používa rovnakú cestu pre súbor aj priečinok.");
    }
    const segments = filePath.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      if (files.has(segments.slice(0, index).join("/"))) {
        throw new Error("Záložný manifest obsahuje konfliktné cesty.");
      }
    }
  }
  const expectedChunks = new Map([...files.keys()].map((filePath) => [filePath, []]));
  const partIndexes = new Set();
  const payloadPaths = new Set();
  for (const part of manifest.dataParts) {
    if (!part || !Number.isSafeInteger(part.index) || part.index < 1
      || partIndexes.has(part.index) || !Array.isArray(part.chunks)
      || !Number.isSafeInteger(part.size) || part.size < 0 || part.size > DATA_PART_PAYLOAD_LIMIT) {
      throw new Error("Záložný manifest obsahuje neplatnú dátovú časť.");
    }
    partIndexes.add(part.index);
    let partSize = 0;
    for (const chunk of part.chunks) {
      const file = typeof chunk?.path === "string" ? files.get(chunk.path) : null;
      if (!file || !Number.isSafeInteger(chunk.offset) || chunk.offset < 0
        || !Number.isSafeInteger(chunk.size) || chunk.size < 0
        || chunk.offset + chunk.size > file.size
        || typeof chunk.payloadPath !== "string"
        || !safeArchivePath(chunk.payloadPath)
        || !/^payload\/\d{8}\.bin$/.test(chunk.payloadPath)
        || payloadPaths.has(`${part.index}:${chunk.payloadPath}`)) {
        throw new Error("Záložný manifest obsahuje neplatný fragment súboru.");
      }
      payloadPaths.add(`${part.index}:${chunk.payloadPath}`);
      expectedChunks.get(chunk.path).push({ offset: chunk.offset, size: chunk.size });
      partSize += chunk.size;
    }
    if (partSize !== part.size) throw new Error("Veľkosť dátovej časti nesúhlasí.");
  }
  if (partIndexes.size !== manifest.dataParts.length
    || manifest.dataParts.some((part, index) => part.index !== index + 1)) {
    throw new Error("Číslovanie dátových častí nie je úplné.");
  }
  for (const [filePath, chunks] of expectedChunks) {
    const file = files.get(filePath);
    chunks.sort((left, right) => left.offset - right.offset);
    let expectedOffset = 0;
    for (const chunk of chunks) {
      if (chunk.offset !== expectedOffset) {
        throw new Error(`Fragmenty súboru ${filePath} nie sú úplné alebo sa prekrývajú.`);
      }
      expectedOffset += chunk.size;
    }
    if (expectedOffset !== file.size || (file.size === 0 && chunks.length !== 1)) {
      throw new Error(`Fragmenty súboru ${filePath} nie sú úplné.`);
    }
  }
}

async function extractDatabaseZip(databaseArchivePath, destinationDirectory) {
  const { zipFile, entries } = await openZipArchive(
    databaseArchivePath,
    MAX_DATABASE_SIZE + MAX_MANIFEST_SIZE,
  );
  try {
    if (entries.size !== 2 || !entries.has("manifest.json") || !entries.has("database.json")) {
      throw new Error("Databázový ZIP archív má neplatný obsah.");
    }
    const manifestBuffer = await readZipEntryBuffer(
      zipFile,
      entries.get("manifest.json"),
      MAX_MANIFEST_SIZE,
    );
    const manifest = JSON.parse(manifestBuffer.toString("utf8"));
    validateSetManifest(manifest);
    const databaseEntry = entries.get("database.json");
    if (databaseEntry.uncompressedSize !== manifest.databaseSize) {
      throw new Error("Veľkosť databázového snapshotu nesúhlasí.");
    }
    const extractedDirectory = path.join(destinationDirectory, "database");
    fs.mkdirSync(extractedDirectory);
    const databasePath = path.join(extractedDirectory, "database.json");
    await streamZipEntry(zipFile, databaseEntry, databasePath, {
      expectedSize: manifest.databaseSize,
      maxSize: MAX_DATABASE_SIZE,
    });
    const databaseBuffer = fs.readFileSync(databasePath);
    if (crypto.createHash("sha256").update(databaseBuffer).digest("hex") !== manifest.databaseSha256) {
      throw new Error("Kontrolný súčet databázovej zálohy nesúhlasí.");
    }
    const database = JSON.parse(databaseBuffer.toString("utf8"), decodeJsonValue);
    validateDatabaseSnapshot(database);
    return { manifest, database };
  } finally {
    closeZipArchive(zipFile);
  }
}

async function extractDatabaseSet(databaseArchivePath, destinationDirectory, encryptionKey) {
  if (fs.statSync(databaseArchivePath).size > MAX_ARTIFACT_SIZE) {
    throw new Error("Databázový súbor prekračuje limit 1 GB.");
  }
  if (isZipArchive(databaseArchivePath)) {
    return extractDatabaseZip(databaseArchivePath, destinationDirectory);
  }
  const payloadPath = path.join(destinationDirectory, "database-payload.tar.gz");
  await decryptBackupFile(databaseArchivePath, payloadPath, encryptionKey);
  const { entries } = await listSafeTarEntries(payloadPath);
  if (entries.length !== 2
    || !entries.includes("manifest.json")
    || !entries.includes("database.json")) {
    throw new Error("Databázový archív má neplatný obsah.");
  }
  const manifest = await readTarJson(payloadPath, "manifest.json");
  validateSetManifest(manifest);
  const databaseInfo = await execFileAsync("tar", ["-tvzf", payloadPath], {
    maxBuffer: 20 * 1024 * 1024,
  });
  const databaseLine = databaseInfo.stdout.split(/\r?\n/).find((line) => line.endsWith("database.json"));
  if (!databaseLine) throw new Error("Databázový archív neobsahuje databázový snapshot.");
  const sizeFields = databaseLine.trim().split(/\s+/);
  const recordedSize = [sizeFields[2], sizeFields[4]].map(Number)
    .find((size) => Number.isSafeInteger(size) && size === manifest.databaseSize);
  if (recordedSize === undefined) throw new Error("Veľkosť databázového snapshotu nesúhlasí.");

  const extractedDirectory = path.join(destinationDirectory, "database");
  fs.mkdirSync(extractedDirectory);
  await runTar(["-xzf", payloadPath, "-C", extractedDirectory]);
  const databasePath = path.join(extractedDirectory, "database.json");
  const databaseBuffer = fs.readFileSync(databasePath);
  if (databaseBuffer.length !== manifest.databaseSize
    || crypto.createHash("sha256").update(databaseBuffer).digest("hex") !== manifest.databaseSha256) {
    throw new Error("Kontrolný súčet databázovej zálohy nesúhlasí.");
  }
  const database = JSON.parse(databaseBuffer.toString("utf8"), decodeJsonValue);
  validateDatabaseSnapshot(database);
  return { manifest, database };
}

function validateDataPartManifest(partManifest, expectedManifest) {
  if (!partManifest || partManifest.format !== SET_FORMAT
    || partManifest.version !== SET_VERSION || partManifest.component !== "data"
    || partManifest.backupId !== expectedManifest.backupId
    || partManifest.scope !== expectedManifest.scope
    || String(partManifest.companyId || "") !== String(expectedManifest.companyId || "")
    || !Number.isSafeInteger(partManifest.index)
    || !Number.isSafeInteger(partManifest.count)
    || partManifest.count !== expectedManifest.dataParts.length
    || !Array.isArray(partManifest.chunks)) {
    throw new Error("Dátová časť nepatrí k vybranej zálohovacej sade.");
  }
  const expectedPart = expectedManifest.dataParts[partManifest.index - 1];
  if (!expectedPart || partManifest.index < 1
    || JSON.stringify(partManifest.chunks) !== JSON.stringify(expectedPart.chunks)) {
    throw new Error("Obsah dátovej časti nezodpovedá databázovému manifestu.");
  }
  return expectedPart;
}

async function restoreZipDataPart({
  archivePath,
  expectedManifest,
  restoredPaths,
  stagedDataDirectory,
}) {
  const { zipFile, entries } = await openZipArchive(
    archivePath,
    DATA_PART_PAYLOAD_LIMIT + MAX_PART_MANIFEST_SIZE,
  );
  try {
    const manifestEntry = entries.get("part-manifest.json");
    if (!manifestEntry) throw new Error("Dátová ZIP časť neobsahuje manifest.");
    const partManifestBuffer = await readZipEntryBuffer(
      zipFile,
      manifestEntry,
      MAX_PART_MANIFEST_SIZE,
    );
    const partManifest = JSON.parse(partManifestBuffer.toString("utf8"));
    const expectedPart = validateDataPartManifest(partManifest, expectedManifest);
    const expectedEntries = new Set([
      "part-manifest.json",
      ...expectedPart.chunks.map((chunk) => chunk.payloadPath),
    ]);
    if (entries.size !== expectedEntries.size
      || [...expectedEntries].some((entry) => !entries.has(entry))) {
      throw new Error("Dátová ZIP časť obsahuje chýbajúce alebo neočakávané súbory.");
    }
    if (expectedPart.chunks.reduce((total, chunk) => total + chunk.size, 0) > DATA_PART_PAYLOAD_LIMIT) {
      throw new Error("Dátová časť prekračuje povolenú veľkosť.");
    }
    for (const chunk of expectedPart.chunks) {
      if (entries.get(chunk.payloadPath).uncompressedSize !== chunk.size) {
        throw new Error(`Veľkosť fragmentu ${chunk.path} nezodpovedá manifestu.`);
      }
    }
    if (restoredPaths.has(partManifest.index)) {
      throw new Error("Dátová časť je v zálohe duplicitná.");
    }
    restoredPaths.add(partManifest.index);

    for (const chunk of expectedPart.chunks) {
      const entry = entries.get(chunk.payloadPath);
      const destinationPath = path.join(stagedDataDirectory, ...chunk.path.split("/"));
      fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
      if (!restoredPaths.filePaths.has(chunk.path)) {
        fs.closeSync(fs.openSync(destinationPath, "w", 0o600));
        restoredPaths.filePaths.add(chunk.path);
      }
      if (chunk.size > 0) {
        await streamZipEntry(zipFile, entry, destinationPath, {
          expectedSize: chunk.size,
          maxSize: chunk.size,
          flags: "r+",
          start: chunk.offset,
        });
      } else {
        await readZipEntryBuffer(zipFile, entry, 0);
      }
    }
  } finally {
    closeZipArchive(zipFile);
  }
}

async function restoreDataPart({
  archivePath,
  partDirectory,
  encryptionKey,
  expectedManifest,
  restoredPaths,
  stagedDataDirectory,
}) {
  if (fs.statSync(archivePath).size > MAX_ARTIFACT_SIZE) {
    throw new Error("Dátová časť prekračuje limit 1 GB.");
  }
  if (isZipArchive(archivePath)) {
    return restoreZipDataPart({
      archivePath,
      expectedManifest,
      restoredPaths,
      stagedDataDirectory,
    });
  }
  const tarPath = path.join(partDirectory, "data-payload.tar.gz");
  await decryptBackupFile(archivePath, tarPath, encryptionKey);
  const { entries, verboseEntries } = await listSafeTarEntries(tarPath);
  if (!entries.includes("part-manifest.json")) {
    throw new Error("Dátová časť neobsahuje manifest.");
  }
  const partManifest = await readTarJson(tarPath, "part-manifest.json", MAX_PART_MANIFEST_SIZE);
  const expectedPart = validateDataPartManifest(partManifest, expectedManifest);
  const expectedEntries = new Set([
    "part-manifest.json",
    ...expectedPart.chunks.map((chunk) => chunk.payloadPath),
  ]);
  if (entries.some((entry) => entry !== "payload" && !expectedEntries.has(entry))
    || [...expectedEntries].some((entry) => !entries.includes(entry))) {
    throw new Error("Dátová časť obsahuje chýbajúce alebo neočakávané súbory.");
  }
  const expectedPartSize = expectedPart.chunks.reduce((total, chunk) => total + chunk.size, 0);
  if (expectedPartSize > DATA_PART_PAYLOAD_LIMIT) {
    throw new Error("Dátová časť prekračuje povolenú veľkosť.");
  }
  for (const chunk of expectedPart.chunks) {
    const entryIndex = entries.indexOf(chunk.payloadPath);
    const fields = verboseEntries[entryIndex]?.trim().split(/\s+/) || [];
    const recordedSize = [fields[2], fields[4]].map(Number)
      .find((size) => Number.isSafeInteger(size) && size === chunk.size);
    if (recordedSize === undefined) {
      throw new Error(`Veľkosť fragmentu ${chunk.path} nezodpovedá manifestu.`);
    }
  }
  if (restoredPaths.has(partManifest.index)) {
    throw new Error("Dátová časť je v zálohe duplicitná.");
  }
  restoredPaths.add(partManifest.index);
  const extractionDirectory = path.join(partDirectory, "extracted");
  fs.mkdirSync(extractionDirectory);
  await runTar(["-xzf", tarPath, "-C", extractionDirectory]);

  for (const chunk of expectedPart.chunks) {
    const sourcePath = path.join(extractionDirectory, ...chunk.payloadPath.split("/"));
    const sourceStat = fs.statSync(sourcePath);
    if (!sourceStat.isFile() || sourceStat.size !== chunk.size) {
      throw new Error(`Fragment ${chunk.path} má neplatnú veľkosť.`);
    }
    const destinationPath = path.join(stagedDataDirectory, ...chunk.path.split("/"));
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    if (!restoredPaths.filePaths.has(chunk.path)) {
      fs.closeSync(fs.openSync(destinationPath, "w", 0o600));
      restoredPaths.filePaths.add(chunk.path);
    }
    if (chunk.size > 0) {
      await pipeline(
        fs.createReadStream(sourcePath),
        fs.createWriteStream(destinationPath, {
          flags: "r+",
          start: chunk.offset,
        }),
      );
    }
  }
}

async function verifyStagedData(stagedDataDirectory, manifest) {
  for (const directory of manifest.dataDirectories) {
    fs.mkdirSync(path.join(stagedDataDirectory, ...directory.split("/")), { recursive: true });
  }
  const actualFiles = listFilesAndDirectories(stagedDataDirectory).files;
  if (actualFiles.length !== manifest.dataFiles.length) {
    throw new Error("Obnovené súbory nezodpovedajú databázovému manifestu.");
  }
  const expectedFiles = new Map(manifest.dataFiles.map((file) => [file.path, file]));
  for (const file of actualFiles) {
    const expected = expectedFiles.get(file.path);
    if (!expected || file.size !== expected.size
      || await hashFile(file.absolutePath) !== expected.sha256) {
      throw new Error(`Kontrolný súčet dátového súboru ${file.path} nesúhlasí.`);
    }
  }
}

function copyFile(sourcePath, destinationPath) {
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.copyFileSync(sourcePath, destinationPath);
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
    if (hadDestination && fs.existsSync(previousDirectory)) {
      fs.renameSync(previousDirectory, destinationDirectory);
    }
    throw error;
  }
}

async function prepareBackupSet({
  dataDirectory,
  databaseArchivePath,
  dataPartPaths,
  encryptionKey,
  scope = null,
  companyId = null,
}) {
  if (!dataDirectory || !databaseArchivePath || !Array.isArray(dataPartPaths)) {
    throw new Error("Na overenie zálohovacej sady chýbajú povinné súbory alebo nastavenia.");
  }
  const currentDataDirectory = fs.realpathSync(dataDirectory);
  const restoreDirectory = fs.mkdtempSync(path.join(
    path.dirname(currentDataDirectory),
    ".fakturka-verify-set-",
  ));
  const stagedDataDirectory = path.join(restoreDirectory, "data");
  fs.mkdirSync(stagedDataDirectory);

  try {
    const { manifest, database } = await extractDatabaseSet(
      databaseArchivePath,
      restoreDirectory,
      encryptionKey,
    );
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
    if (dataPartPaths.length !== manifest.dataParts.length) {
      throw new Error("Vyberte všetky dátové časti patriace k databázovej zálohe.");
    }

    const restoredParts = new Set();
    restoredParts.filePaths = new Set();
    for (let index = 0; index < dataPartPaths.length; index += 1) {
      const partDirectory = path.join(restoreDirectory, `part-${index + 1}`);
      fs.mkdirSync(partDirectory);
      await restoreDataPart({
        archivePath: dataPartPaths[index],
        partDirectory,
        encryptionKey,
        expectedManifest: manifest,
        restoredPaths: restoredParts,
        stagedDataDirectory,
      });
    }
    if (restoredParts.size !== manifest.dataParts.length) {
      throw new Error("V zálohe chýba jedna alebo viac dátových častí.");
    }
    await verifyStagedData(stagedDataDirectory, manifest);
    return {
      currentDataDirectory,
      database,
      manifest,
      restoreDirectory,
      selectedCompanyId,
      stagedDataDirectory,
    };
  } catch (error) {
    fs.rmSync(restoreDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function verifyBackupSet(options) {
  const prepared = await prepareBackupSet(options);
  try {
    return { manifest: prepared.manifest, database: prepared.database };
  } finally {
    fs.rmSync(prepared.restoreDirectory, { recursive: true, force: true });
  }
}

async function restoreBackupSet({
  pool,
  dataDirectory,
  databaseArchivePath,
  dataPartPaths,
  encryptionKey,
  scope = null,
  companyId = null,
}) {
  if (!pool) throw new Error("Na obnovu zálohovacej sady chýba databázové pripojenie.");
  const prepared = await prepareBackupSet({
    dataDirectory,
    databaseArchivePath,
    dataPartPaths,
    encryptionKey,
    scope,
    companyId,
  });
  const {
    currentDataDirectory,
    database,
    manifest,
    restoreDirectory,
    selectedCompanyId,
    stagedDataDirectory,
  } = prepared;
  try {
    if (manifest.scope === "COMPANY") {
      const connection = await pool.getConnection();
      const previousDatabase = await createDatabaseSnapshot(connection, {
        companyId: selectedCompanyId,
        includeCredentials: true,
      });
      const previousCompanyDataDirectory = path.join(restoreDirectory, "previous-company-data");
      fs.mkdirSync(previousCompanyDataDirectory);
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
      previousDatabase = await createDatabaseSnapshot(connection, { includeCredentials: true });
      const cloudConfigurationPath = path.join(currentDataDirectory, ".backup-cloud.json");
      const preservedCloudConfiguration = path.join(restoreDirectory, ".backup-cloud.json");
      if (fs.existsSync(cloudConfigurationPath)) {
        fs.copyFileSync(cloudConfigurationPath, preservedCloudConfiguration);
      }
      await restoreFullDatabase(connection, database);
      databaseChanged = true;
      directorySwap = replaceDirectory(
        stagedDataDirectory,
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
  DATA_PART_PAYLOAD_LIMIT,
  MAX_ARTIFACT_SIZE,
  createBackupDataPart,
  createBackupSet,
  planDataParts,
  restoreBackupSet,
  verifyBackupSet,
};
