const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const FILE_TYPES = [
  { mimeType: "application/pdf", extension: "pdf", matches: (buffer) => buffer.subarray(0, 1024).includes(Buffer.from("%PDF-")) },
  {
    mimeType: "application/xml",
    extension: "xml",
    matches: (buffer) => /^(?:\uFEFF)?\s*<(?:(?:\?xml\b)|[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)(?:[\s?>/])/i
      .test(buffer.subarray(0, 1024).toString("utf8")),
  },
  { mimeType: "image/jpeg", extension: "jpg", matches: (buffer) => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
  { mimeType: "image/png", extension: "png", matches: (buffer) => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { mimeType: "image/gif", extension: "gif", matches: (buffer) => ["GIF87a", "GIF89a"].includes(buffer.subarray(0, 6).toString("ascii")) },
  { mimeType: "image/tiff", extension: "tif", matches: (buffer) => ["49492a00", "4d4d002a"].includes(buffer.subarray(0, 4).toString("hex")) },
  { mimeType: "image/webp", extension: "webp", matches: (buffer) => buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP" },
  { mimeType: "application/zip", extension: "zip", matches: (buffer) => buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) },
];

function safePathSegment(value) {
  const segment = String(value || "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return segment || "unknown";
}

function safeFileName(value) {
  const baseName = path.basename(String(value || "doklad"))
    .normalize("NFKC")
    .replace(/[\\/\r\n"]/g, "_")
    .replace(/[^\p{L}\p{N}._ -]+/gu, "_")
    .trim()
    .slice(0, 180);
  return baseName || "doklad";
}

function detectFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("Príloha je prázdna alebo nemá platný formát.");
  }
  const fileType = FILE_TYPES.find((type) => type.matches(buffer));
  if (!fileType) throw new Error("Príloha má nepodporovaný formát (PDF, obrázok alebo Peppol ZIP).");
  return fileType;
}

function createExpenseArchive({ directory }) {
  if (!directory) throw new Error("Chýba adresár archívu nákladov.");
  const rootDirectory = path.resolve(directory);

  function archiveBuffer({ companyId, buffer }) {
    if (!companyId) throw new Error("Príloha nemá companyId pre archív.");
    const fileType = detectFileType(buffer);
    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const companyDirectory = path.join(rootDirectory, safePathSegment(companyId));
    const fileName = `${sha256}.${fileType.extension}`;
    const filePath = path.join(companyDirectory, fileName);
    fs.mkdirSync(companyDirectory, { recursive: true });
    if (fs.existsSync(filePath)) {
      return {
        relativePath: path.relative(rootDirectory, filePath),
        sha256,
        byteLength: buffer.length,
        contentType: fileType.mimeType,
        extension: fileType.extension,
        created: false,
      };
    }

    const temporaryPath = path.join(
      companyDirectory,
      `.${fileName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    try {
      fs.writeFileSync(temporaryPath, buffer, { flag: "wx" });
      fs.renameSync(temporaryPath, filePath);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      if (error.code !== "EEXIST" || !fs.existsSync(filePath)) throw error;
    }

    return {
      relativePath: path.relative(rootDirectory, filePath),
      sha256,
      byteLength: buffer.length,
      contentType: fileType.mimeType,
      extension: fileType.extension,
      created: true,
    };
  }

  function resolveArchivePath(relativePath) {
    const resolvedPath = path.resolve(rootDirectory, String(relativePath || ""));
    if (!resolvedPath.startsWith(`${rootDirectory}${path.sep}`)) {
      throw new Error("Neplatná cesta k prílohe.");
    }
    return resolvedPath;
  }

  return { archiveBuffer, resolveArchivePath, rootDirectory };
}

module.exports = { createExpenseArchive, detectFileType, safeFileName, safePathSegment };
