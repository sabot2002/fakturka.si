const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function safePathSegment(value) {
  const segment = String(value || "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return segment || "unknown";
}

function issueYear(document) {
  const match = String(document.issueDate || document.date || "").match(/^(\d{4})/);
  return match ? match[1] : String(new Date().getFullYear());
}

function createDocumentArchive({ directory }) {
  if (!directory) throw new Error("Chýba adresár archívu dokumentov.");

  function getDocumentDirectory(document) {
    if (!document?.companyId) throw new Error("Dokument nemá companyId pre archív.");
    return path.join(directory, issueYear(document), safePathSegment(document.companyId));
  }

  function getArtifactPrefix(document, artifact) {
    const number = document.displayNumber || document.remoteNumber || document.number;
    if (!number) throw new Error("Dokument nemá číslo pre archív.");
    if (!/^[a-z0-9-]+$/i.test(String(artifact || ""))) {
      throw new Error("Neplatný typ súboru v archíve.");
    }
    return `${safePathSegment(number)}--${artifact}--`;
  }

  function has({ document, artifact }) {
    const targetDirectory = getDocumentDirectory(document);
    if (!fs.existsSync(targetDirectory)) return false;
    const prefix = getArtifactPrefix(document, artifact);
    return fs.readdirSync(targetDirectory).some((name) => name.startsWith(prefix));
  }

  function archive({ document, artifact, extension, buffer }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("Archív nedostal neprázdny súbor.");
    }
    const normalizedExtension = String(extension || "").replace(/^\./, "").toLowerCase();
    if (!/^[a-z0-9]+$/.test(normalizedExtension)) {
      throw new Error("Neplatná prípona súboru v archíve.");
    }

    const targetDirectory = getDocumentDirectory(document);
    fs.mkdirSync(targetDirectory, { recursive: true });

    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const fileName = `${getArtifactPrefix(document, artifact)}${sha256}.${normalizedExtension}`;
    const filePath = path.join(targetDirectory, fileName);
    if (fs.existsSync(filePath)) {
      return { filePath, fileName, sha256, created: false };
    }

    const temporaryPath = path.join(
      targetDirectory,
      `.${fileName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    let created = true;
    try {
      fs.writeFileSync(temporaryPath, buffer, { flag: "wx" });
      fs.renameSync(temporaryPath, filePath);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      if (error.code !== "EEXIST" || !fs.existsSync(filePath)) throw error;
      created = false;
    }

    return { filePath, fileName, sha256, created };
  }

  return { archive, has };
}

module.exports = { createDocumentArchive };
