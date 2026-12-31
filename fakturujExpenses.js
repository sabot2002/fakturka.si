const axios = require("axios");
const fs = require("node:fs");
const yauzl = require("yauzl");
const { safeFileName } = require("./expenseArchive");

const MAX_PEEPPOL_PDF_SIZE = 10 * 1024 * 1024;
const MAX_PEEPPOL_PDF_TOTAL_SIZE = 25 * 1024 * 1024;

function getExpenseId(expense) {
  return String(expense?._id || expense?.id || "");
}

function normalizeEpoch(value) {
  if (value == null || value === "") return null;
  const numeric = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(numeric)) return Math.trunc(numeric);
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeAmount(value) {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function normalizeExpense(expense, companyId, syncedAt) {
  const remoteId = getExpenseId(expense);
  if (!/^[a-f0-9]{24}$/i.test(remoteId)) {
    throw new Error("Fakturuj.si vrátil náklad s neplatným ID.");
  }
  return {
    companyId: String(companyId),
    remoteId,
    source: String(expense.source || ""),
    state: String(expense.state || ""),
    name: String(expense.name || ""),
    expenseNumber: String(expense.expenseNumber || ""),
    supplierInvoiceNumber: String(expense.supplierInvoiceNumber || ""),
    price: normalizeAmount(expense.price),
    vatAmount: normalizeAmount(expense.vatAmount),
    currency: String(expense.currency || "EUR").slice(0, 3),
    issueDate: normalizeEpoch(expense.issueDate),
    dueDate: normalizeEpoch(expense.dueDate),
    deliveryDate: normalizeEpoch(expense.deliveryDate),
    receivedAt: normalizeEpoch(expense.receivedAt),
    paidAt: normalizeEpoch(expense.paidAt),
    approvalStatus: String(expense.approval?.status || ""),
    rawData: expense,
    syncedAt,
  };
}

function extractPeppolPdfAttachments(zipBuffer) {
  return new Promise((resolve, reject) => {
    const pdfs = [];
    const warnings = [];
    let totalSize = 0;
    let zipFile;

    const fail = (error) => {
      if (zipFile) zipFile.close();
      reject(error);
    };

    yauzl.fromBuffer(zipBuffer, {
      lazyEntries: true,
      validateEntrySizes: true,
    }, (openError, openedZip) => {
      if (openError) {
        reject(openError);
        return;
      }
      zipFile = openedZip;
      zipFile.on("error", fail);
      zipFile.on("end", () => resolve({ pdfs, warnings }));
      zipFile.on("entry", (entry) => {
        if (entry.fileName.endsWith("/") || !/\.pdf$/i.test(entry.fileName)) {
          zipFile.readEntry();
          return;
        }
        if (entry.uncompressedSize > MAX_PEEPPOL_PDF_SIZE
          || totalSize + entry.uncompressedSize > MAX_PEEPPOL_PDF_TOTAL_SIZE) {
          warnings.push(`PDF príloha ${safeFileName(entry.fileName)} prekračuje limit archívu.`);
          zipFile.readEntry();
          return;
        }

        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError) {
            fail(streamError);
            return;
          }
          const chunks = [];
          let size = 0;
          stream.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_PEEPPOL_PDF_SIZE) {
              stream.destroy(new Error("PDF príloha prekročila bezpečnostný limit."));
              return;
            }
            chunks.push(chunk);
          });
          stream.on("error", fail);
          stream.on("end", () => {
            totalSize += size;
            pdfs.push({
              filename: safeFileName(entry.fileName.split(/[\\/]/).pop()),
              buffer: Buffer.concat(chunks),
            });
            zipFile.readEntry();
          });
        });
      });
      zipFile.readEntry();
    });
  });
}

async function archivePeppolPdfAttachments({ zipBuffer, companyId, expense, archive, store }) {
  if (await store.hasRemoteAttachment(companyId, expense.remoteId, "PEPPOL_ATTACHMENT")) {
    return { count: 0, warnings: [] };
  }
  const { pdfs, warnings } = await extractPeppolPdfAttachments(zipBuffer);
  let count = 0;
  for (const [index, pdf] of pdfs.entries()) {
    try {
      const file = archive.archiveBuffer({ companyId, buffer: pdf.buffer });
      await store.addRemoteAttachment({
        companyId,
        remoteId: expense.remoteId,
        sourceType: "PEPPOL_ATTACHMENT",
        attachmentIndex: index,
        filename: pdf.filename,
        file,
      });
      count++;
    } catch (error) {
      warnings.push(`PDF príloha ${pdf.filename}: ${error.message}`);
    }
  }
  return { count, warnings };
}

async function fetchAllExpenses({ apiConfig, companyId, request = axios.get }) {
  if (!apiConfig?.url || !apiConfig?.key || !apiConfig?.fakturujCompanyId) {
    throw new Error("Pre firmu nie je nakonfigurované API Fakturuj.si.");
  }

  const baseUrl = apiConfig.url.replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${apiConfig.key}` };
  const allExpenses = [];
  let offset = 0;
  let totalCount = null;

  do {
    const response = await request(`${baseUrl}/expenses`, {
      headers,
      params: {
        companyId: apiConfig.fakturujCompanyId,
        limit: 100,
        offset,
        sortBy: "issueDate",
        sortDir: "desc",
      },
      timeout: 30000,
    });
    const payload = response.data;
    if (payload?.success !== true || !Array.isArray(payload.data)
      || !Number.isInteger(payload.totalCount) || payload.totalCount < 0) {
      throw new Error("Odpoveď zo zoznamu nákladov Fakturuj.si nemá očakávaný formát.");
    }
    if (payload.data.some((expense) => !expense || typeof expense !== "object" || Array.isArray(expense))) {
      throw new Error("Odpoveď zo zoznamu nákladov obsahuje neplatný záznam.");
    }

    allExpenses.push(...payload.data);
    totalCount = payload.totalCount;
    if (payload.data.length === 0) break;
    offset += payload.data.length;
  } while (offset < totalCount);

  return allExpenses.map((expense) => normalizeExpense(expense, companyId, new Date().toISOString()));
}

async function syncFakturujExpenses({ apiConfig, companyId, store, archive, request = axios.get }) {
  const expenses = await fetchAllExpenses({ apiConfig, companyId, request });
  await store.upsertRemoteExpenses(companyId, expenses);

  let archivedPeppol = 0;
  const warnings = [];
  for (const expense of expenses) {
    if (String(expense.source).toUpperCase() !== "PEPPOL") continue;

    const baseUrl = apiConfig.url.replace(/\/+$/, "");
    const fileBaseName = expense.supplierInvoiceNumber || expense.expenseNumber || expense.remoteId;
    let archivedFiles = 0;
    for (const document of [
      { format: "xml", sourceType: "PEPPOL_XML", extension: "xml" },
      { format: "zip", sourceType: "PEPPOL_ZIP", extension: "zip" },
    ]) {
      if (await store.hasRemoteAttachment(companyId, expense.remoteId, document.sourceType)) {
        if (document.format === "zip"
          && !await store.hasRemoteAttachment(companyId, expense.remoteId, "PEPPOL_ATTACHMENT")
          && typeof store.getRemoteAttachment === "function") {
          try {
            const existingZip = await store.getRemoteAttachment(companyId, expense.remoteId, "PEPPOL_ZIP");
            if (existingZip) {
              const zipBuffer = fs.readFileSync(archive.resolveArchivePath(existingZip.relativePath));
              const extracted = await archivePeppolPdfAttachments({
                zipBuffer, companyId, expense, archive, store,
              });
              archivedFiles += extracted.count;
              warnings.push(...extracted.warnings.map((warning) => `Peppol ${expense.remoteId}: ${warning}`));
            }
          } catch (error) {
            warnings.push(`Peppol ZIP ${expense.remoteId}: PDF prílohy sa nepodarilo spracovať (${error.message}).`);
          }
        }
        continue;
      }
      try {
        const response = await request(
          `${baseUrl}/expenses/${encodeURIComponent(expense.remoteId)}/peppol/${document.format}`,
          {
            headers: { Authorization: `Bearer ${apiConfig.key}` },
            responseType: "arraybuffer",
            timeout: 30000,
          },
        );
        const buffer = Buffer.from(response.data);
        const file = archive.archiveBuffer({ companyId, buffer });
        await store.addRemoteAttachment({
          companyId,
          remoteId: expense.remoteId,
          sourceType: document.sourceType,
          filename: `${fileBaseName}.${document.extension}`,
          file,
        });
        archivedFiles++;
        if (document.format === "zip") {
          try {
            const extracted = await archivePeppolPdfAttachments({
              zipBuffer: buffer, companyId, expense, archive, store,
            });
            archivedFiles += extracted.count;
            warnings.push(...extracted.warnings.map((warning) => `Peppol ${expense.remoteId}: ${warning}`));
          } catch (error) {
            warnings.push(`Peppol ZIP ${expense.remoteId}: PDF prílohy sa nepodarilo spracovať (${error.message}).`);
          }
        }
      } catch (error) {
        warnings.push(`Peppol ${document.format.toUpperCase()} ${expense.remoteId}: ${error.response?.status || error.message}`);
      }
    }
    if (archivedFiles > 0) archivedPeppol++;
  }

  await store.setChannelSyncResult(companyId, "api", {
    syncedAt: new Date().toISOString(),
    error: null,
  });
  return { count: expenses.length, archivedPeppol, warnings };
}

module.exports = {
  fetchAllExpenses,
  extractPeppolPdfAttachments,
  normalizeExpense,
  normalizeEpoch,
  syncFakturujExpenses,
};
