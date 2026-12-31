const path = require("path");
const os = require("node:os");
const { pipeline } = require("node:stream/promises");
const crypto = require("node:crypto");
require("dotenv").config({ path: path.join(__dirname, ".env") });
process.env.PUPPETEER_CACHE_DIR = path.join(__dirname, ".cache", "puppeteer");
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "tajny_kluc_pre_sifrovanie_hesiel_123";
const {
  decryptText: decryptSecret,
  encryptText: encryptSecret,
  isEncryptedText,
} = require("./secretEncryption");
const encryptText = (text) => encryptSecret(text, ENCRYPTION_KEY);
const decryptText = (text) => decryptSecret(text, ENCRYPTION_KEY);

function isAccountantSender(value) {
    return value === true || value === "true";
}

const express = require("express");
const session = require("express-session");
const fs = require("fs");
const xlsx = require("xlsx");
const multer = require("multer");
const { XMLBuilder, XMLParser } = require("fast-xml-parser");
const axios = require("axios");
const nodemailer = require("nodemailer");
const yazl = require("yazl");
const documentStore = require("./documentStore");
const { generatePaymentUbl } = require("./ubl");
const { generatePaymentQr } = require("./paymentQr");
const {
  LOCKED_QUOTATION_STATES,
  buildRemotePaymentRequest,
  buildRemoteStateRequest,
  getAdvanceInvoicePaidAt,
  getAdvanceInvoicePaymentState,
  getAdvanceInvoiceStateChangeError,
  getInvoiceRemainingAmount,
  isRemoteInvoiceContentLocked,
  getQuotationStateChangeError,
  hasAdvanceInvoicePayments,
} = require("./documentStatus");
const { createDocumentArchive } = require("./documentArchive");
const { canAdminUnlockDocument } = require("./public/documentAdminActions");
const { hasLinkedChildDocument } = require("./documentRelations");
const { validateCreditNote } = require("./creditNote");
const { buildFakturujCreditNotePayload } = require("./fakturujCreditNote");
const {
  checkRemoteDocuments,
  fetchRemoteUbl,
  getRemoteCollection,
  getRemoteDocumentType,
  sendRemoteInvoiceToPeppol,
} = require("./fakturujDocument");
const { buildFakturujDocumentCreateIdempotencyKey } = require("./fakturujIdempotency");
const { buildFakturujDocumentNote } = require("./fakturujDocumentNote");
const {
  buildAdvancePaymentRequest,
  parseAdvancePaymentResponse,
} = require("./fakturujAdvancePayment");
const { getSmtpSettings } = require("./smtpSettings");
const expenseStore = require("./expenseStore");
const { createExpenseArchive, detectFileType, safeFileName } = require("./expenseArchive");
const { parseExpenseUbl } = require("./expenseUblPreview");
const { fetchAllExpenses, normalizeExpense, syncFakturujExpenses } = require("./fakturujExpenses");
const {
  buildFakturujExpensePayload,
  findDuplicateExpense,
  normalizeManualExpenseInput,
} = require("./manualExpense");
const {
  ensureFakturujSupplierContact,
  syncFakturujSupplierContacts,
} = require("./fakturujSupplierSync");
const {
  attachExpenseReceipt,
  createExpense: createFakturujExpense,
  fetchExpenseDetail,
  fetchExpenseSuppliers,
  patchExpense: patchFakturujExpense,
  patchExpenseState,
} = require("./fakturujExpenseApi");
const { syncImapAttachments, verifyImapConnection } = require("./imapExpenseSync");
const {
  assertDocumentNumberMatchesRemoteNext,
  getRemoteNextDocumentNumber,
} = require("./fakturujNumbering");
const {
  ImapSettingsError,
  isImapEnabled,
  validateImapSettings,
} = require("./imapSettings");
const { EmailRecipientError, parseEmailRecipients } = require("./emailRecipients");
const {
  createAdminUnlockExpiry,
  getAdminTimeoutMinutes: normalizeAdminTimeoutMinutes,
  hasValidAdminCredentials,
  isAdminUnlockActive,
} = require("./adminAccess");
const {
  canAccessClient,
  canAccessCompany,
  filterCompaniesForUser,
  getUserCompanyIds,
  normalizeCompanyIds,
} = require("./companyAccess");
const { normalizeDashboardPreferences } = require("./public/dashboardPreferences");
const {
  canIssueAdvancePaymentTaxDocument,
  isVatPayer,
  isVatPayerType,
  normalizeCompanyVatSettings,
  shouldAutomaticallyIssueAdvancePaymentTaxDocument,
} = require("./vatProfile");
const {
  createNumberingSequence,
  getCounterAfterDelete,
  getNextSequenceValue,
  normalizeAccountingYear,
} = require("./documentNumbering");
const appDataStore = require("./appDataStore");
const backupService = require("./backupService");
const backupSetService = require("./backupSetService");
const { getBackupFormat } = require("./backupFormat");
const {
  createBackupCloudStorage,
  groupBackupFiles,
} = require("./backupCloudStorage");
const { getPool } = require("./db");
const helpStore = require("./helpStore");

function getCompanyAccountingYear(companyId, settings, fallbackYear = new Date().getFullYear()) {
  const companySettings = settings.perCompany?.[String(companyId)] || {};
  return normalizeAccountingYear(companySettings.accountingYear, fallbackYear);
}
const app = express();
const PORT = process.env.PORT || 8080;
const backupFormat = getBackupFormat();
const puppeteer = require("puppeteer");
const upload = multer({ storage: multer.memoryStorage() });
const helpImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: helpStore.MAX_HELP_IMAGE_BYTES,
    files: 1,
    fields: 5,
    fieldSize: 16 * 1024,
  },
});
const expenseAttachmentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});
const backupUpload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 1 },
});
let backupRestoreInProgress = false;
let backupVerificationInProgress = false;
const pendingBackupDownloads = new Map();
const pendingBackupSets = new Map();
const pendingBackupSetDownloads = new Map();
const pendingBackupUploads = new Map();

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "tajny_kluc",
    resave: false,
    saveUninitialized: false, 
    cookie: { secure: false },
  })
);

app.use(express.static(path.join(__dirname, "public")));

const dataDir = path.resolve(
  process.env.DATA_DIR || path.join(__dirname, "data")
);
const documentArchive = createDocumentArchive({
  directory: path.join(dataDir, "documents"),
});
const expenseArchive = createExpenseArchive({
  directory: path.join(dataDir, "expense-attachments"),
});
const settingsPath = path.join(dataDir, "settings.json");
fs.mkdirSync(dataDir, { recursive: true });
console.info(`Používam dátový adresár: ${dataDir}`);
const backupCloudStorage = createBackupCloudStorage({
  dataDirectory: dataDir,
  encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
});

async function archiveRemoteDocumentArtifacts(document, apiConfig = getConfiguredApiConfig(document.companyId)) {
  if (!apiConfig || !document.remoteId) return { stored: [], pending: [], errors: [] };
  const collection = getRemoteCollection(document);
  if (!collection) return { stored: [], pending: [], errors: [] };

  const baseUrl = apiConfig.url.replace(/\/$/, "");
  const documentUrl = `${baseUrl}/${collection}/${encodeURIComponent(document.remoteId)}`;
  const headers = { Authorization: `Bearer ${apiConfig.key}` };
  const stored = [];
  const pending = [];
  const errors = [];

  const fetchArtifact = async ({ artifact, extension, endpoint, force = false, legacyArtifacts = [] }) => {
    if (!force && (
      documentArchive.has({ document, artifact })
      || legacyArtifacts.some((legacyArtifact) => documentArchive.has({
        document,
        artifact: legacyArtifact,
      }))
    )) return false;
    try {
      const response = await axios.get(`${documentUrl}/${endpoint}`, {
        headers,
        responseType: "arraybuffer",
        timeout: 30000,
      });
      const result = documentArchive.archive({
        document,
        artifact,
        extension,
        buffer: Buffer.from(response.data),
      });
      if (result.created) stored.push(result.fileName);
      return result.created;
    } catch (error) {
      if (error.response?.status === 404) {
        pending.push(artifact);
        return false;
      }
      errors.push(`${artifact}: ${error.response?.status || error.message}`);
      return false;
    }
  };

  await fetchArtifact({ artifact: "fakturuj-pdf", extension: "pdf", endpoint: "pdf" });

  const type = getRemoteDocumentType(document);
  const isInvoiceOrCreditNote = ["PP", "FA", "VF", "DP"].includes(type)
    || (type === "" && collection === "invoices");
  if (!isInvoiceOrCreditNote) {
    await fetchArtifact({
      artifact: "fakturuj-xml",
      extension: "xml",
      endpoint: "ubl",
      legacyArtifacts: ["fakturuj-ubl"],
    });
    return { stored, pending, errors };
  }

  await fetchArtifact({ artifact: "peppol-ubl", extension: "xml", endpoint: "peppol/xml" });
  const mlsCreated = await fetchArtifact({
    artifact: "peppol-mls",
    extension: "xml",
    endpoint: "peppol/mls",
  });
  await fetchArtifact({
    artifact: "peppol-evidence",
    extension: "zip",
    endpoint: "peppol/zip",
    force: mlsCreated,
  });

  return { stored, pending, errors };
}

function scheduleDocumentArchive(document, apiConfig = getConfiguredApiConfig(document.companyId)) {
  setImmediate(() => {
    archiveRemoteDocumentArtifacts(document, apiConfig)
      .then(({ errors }) => {
        if (errors.length > 0) {
          console.error(`Archivácia dokladu ${document.number} nebola úplná: ${errors.join("; ")}`);
        }
      })
      .catch((error) => {
        console.error(`Archivácia dokladu ${document.number} zlyhala: ${error.message}`);
      });
  });
}

let archiveSweepRunning = false;
async function retryPendingDocumentArchives() {
  if (archiveSweepRunning) return;
  archiveSweepRunning = true;
  try {
    const documents = [];
    if (process.env.MYSQL_HOST && process.env.MYSQL_USER && process.env.MYSQL_DATABASE) {
      try {
        documents.push(...await documentStore.listRemoteDocuments());
      } catch (error) {
        console.error(`Načítanie dokladov na opakovanú archiváciu z MariaDB zlyhalo: ${error.message}`);
      }
    }

    const documentsDirectory = path.join(dataDir, "documents");
    if (fs.existsSync(documentsDirectory)) {
      const directories = [
        documentsDirectory,
        ...fs.readdirSync(documentsDirectory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name))
          .map((entry) => path.join(documentsDirectory, entry.name)),
      ];
      for (const directory of directories) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".xml") continue;
          try {
            const document = new XMLParser().parse(
              fs.readFileSync(path.join(directory, entry.name), "utf8"),
            ).document;
            if (document?.remoteId) documents.push(document);
          } catch (error) {
            console.error(`Archív preskočil nečitateľný XML súbor ${entry.name}: ${error.message}`);
          }
        }
      }
    }

    const uniqueDocuments = new Map(
      documents
        .filter((document) => document.remoteId && document.companyId)
        .map((document) => [`${document.companyId}:${document.remoteId}`, document]),
    );
    for (const document of uniqueDocuments.values()) {
      const apiConfig = getConfiguredApiConfig(document.companyId);
      if (!apiConfig) continue;
      const { errors } = await archiveRemoteDocumentArtifacts(document, apiConfig);
      if (errors.length > 0) {
        console.error(`Opakovaná archivácia dokladu ${document.number} nebola úplná: ${errors.join("; ")}`);
      }
    }
  } catch (error) {
    console.error(`Opakovaná archivácia dokladov zlyhala: ${error.message}`);
  } finally {
    archiveSweepRunning = false;
  }
}

const defaultSettings = {
  defaultCompanyId: "", activeCompanyId: "", topBarColor: "#2c3e50", adminTimeoutMinutes: 5,
  docColorCP: "#28a745", docColorZP: "#0056b3", docColorPP: "#dc3545", 
  perCompany: {}, 
  users: {}
};
let runtimeSettings = { ...defaultSettings };
if (!fs.existsSync(settingsPath)) fs.writeFileSync(settingsPath, JSON.stringify(defaultSettings, null, 2));

function getAdminUnlockExpiry(req) {
  const expiresAt = Number(req.session.adminUnlockedUntil);
  if (!isAdminUnlockActive(expiresAt)) {
    delete req.session.adminUnlockedUntil;
    return null;
  }
  return expiresAt;
}

function isAdminRequest(req) {
  return req.session.user?.isAdmin === true || getAdminUnlockExpiry(req) !== null;
}

function hasCompanyAccess(req, companyId) {
  return canAccessCompany(
    req.session.user,
    runtimeSettings,
    companyId,
    isAdminRequest(req),
  );
}

function removeLegacyMainUserSettings(settings) {
  let changed = false;
  for (const companySettings of Object.values(settings.perCompany || {})) {
    if (!companySettings || typeof companySettings !== "object" || Array.isArray(companySettings)) {
      continue;
    }
    if (Object.hasOwn(companySettings, "mainUserId")) {
      delete companySettings.mainUserId;
      changed = true;
    }
  }
  return changed;
}

function filterClientRequestFields(body) {
  const allowedFields = new Set([
    "name",
    "ico",
    "dic",
    "icDph",
    "address",
    "city",
    "zip",
    "country",
    "email",
    "phone",
    "iban",
    "swift",
    "defaultNote",
    "internalNote",
    "finalName",
    "finalAddress",
    "finalCity",
    "finalZip",
    "allowedCompanies",
    "roles",
  ]);
  return Object.fromEntries(
    Object.entries(body || {}).filter(([key]) => allowedFields.has(key)),
  );
}

const getConfiguredApiConfig = (companyId) => {
    const specificUrl = process.env[`API_URL_COMPANY_${companyId}`];
    const specificKey = process.env[`API_KEY_COMPANY_${companyId}`];
    const specificFakturujId = process.env[`FAKTURUJ_COMPANY_ID_${companyId}`];
    const isDisabled = (val) => val === "none" || val === "disabled" || !val;
    if (isDisabled(specificUrl) || isDisabled(specificKey) || isDisabled(specificFakturujId)) return null;
    return { url: specificUrl, key: specificKey, fakturujCompanyId: specificFakturujId };
};

const getFakturujApiMode = (companyId) => {
    const apiConfig = getConfiguredApiConfig(companyId);
    const companySettings = runtimeSettings.perCompany?.[companyId] || {};
    const enabled = companySettings.useFakturujApi !== false;
    return { configured: Boolean(apiConfig), enabled: Boolean(apiConfig) && enabled };
};

const getApiConfig = (companyId) => {
    const mode = getFakturujApiMode(companyId);
    return mode.enabled ? getConfiguredApiConfig(companyId) : null;
};

const activeExpenseSyncs = new Map();

async function syncCompanyExpenses(companyId, { automatic = false } = {}) {
  const normalizedCompanyId = String(companyId || "").trim();
  const companySettings = runtimeSettings.perCompany?.[normalizedCompanyId] || {};
  const apiConfig = getApiConfig(normalizedCompanyId);
  const imapEnabled = isImapEnabled(companySettings);
  if (!apiConfig && !imapEnabled) {
    return { companyId: normalizedCompanyId, skipped: true, reason: "Pre firmu nie je nakonfigurovaný API ani IMAP." };
  }

  if (activeExpenseSyncs.has(normalizedCompanyId)) {
    return activeExpenseSyncs.get(normalizedCompanyId);
  }
  if (automatic && !(await expenseStore.claimAutomaticSync(normalizedCompanyId))) {
    return { companyId: normalizedCompanyId, skipped: true, reason: "Automatická synchronizácia už prebehla v posledných 10 minútach." };
  }

  const syncPromise = (async () => {
    const channels = {};
    if (apiConfig) {
      try {
        channels.api = {
          success: true,
          ...await syncFakturujExpenses({
            apiConfig,
            companyId: normalizedCompanyId,
            store: expenseStore,
            archive: expenseArchive,
          }),
        };
      } catch (error) {
        await expenseStore.setChannelSyncResult(normalizedCompanyId, "api", {
          syncedAt: null,
          error: error.message,
        });
        channels.api = { success: false, error: error.message };
      }
      if (channels.api.success) {
        try {
          channels.contacts = {
            success: true,
            ...await syncFakturujSupplierContacts({
              apiConfig,
              companyId: normalizedCompanyId,
              getClients: () => appDataStore.getClients(),
              saveClient: (client) => appDataStore.saveClient(client),
            }),
          };
        } catch (error) {
          channels.contacts = { success: false, error: error.message };
        }
      }
    } else {
      channels.api = { configured: false, skipped: true };
    }

    if (imapEnabled) {
      try {
        channels.imap = {
          success: true,
          ...await syncImapAttachments({
            companyId: normalizedCompanyId,
            settings: companySettings,
            decryptPassword: (value) => decryptText(value),
            store: expenseStore,
            archive: expenseArchive,
          }),
        };
      } catch (error) {
        channels.imap = { success: false, error: error.message };
      }
    } else {
      channels.imap = { configured: false, skipped: true };
    }

    const warnings = [
      ...(channels.api?.warnings || []),
      ...(channels.contacts?.error ? [`Synchronizácia kontaktov: ${channels.contacts.error}`] : []),
      ...(channels.imap?.warnings || []),
    ];
    const success = Object.values(channels).every((channel) =>
      channel.skipped || channel.success === true,
    );
    return {
      companyId: normalizedCompanyId,
      success,
      channels,
      warnings,
      syncState: await expenseStore.getSyncState(normalizedCompanyId),
    };
  })();
  activeExpenseSyncs.set(normalizedCompanyId, syncPromise);
  try {
    return await syncPromise;
  } finally {
    activeExpenseSyncs.delete(normalizedCompanyId);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseDocumentAmount(value) {
  if (value && typeof value === "object") value = value["#text"] || 0;
  const normalized = String(value ?? "0").replace(/\s/g, "").replace(/[^\d,.-]/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  const parsed = lastComma >= 0 && lastDot >= 0
    ? lastComma > lastDot
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "")
    : lastComma >= 0 ? normalized.replace(",", ".") : normalized;
  const amount = Number(parsed);
  return Number.isFinite(amount) ? amount : 0;
}

function readLocalXmlDocument(documentId) {
  const filePath = getFilePath(documentId);
  if (!filePath) return null;
  return new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document || null;
}

function listCreditNotesForParent(parentDocument, excludeDocumentId = null) {
  const documentsDir = path.join(dataDir, "documents");
  if (!fs.existsSync(documentsDir)) return [];
  const directories = [
    documentsDir,
    ...fs.readdirSync(documentsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name))
      .map((entry) => path.join(documentsDir, entry.name)),
  ];
  const parser = new XMLParser();
  const creditNotes = [];

  for (const directory of directories) {
    for (const file of fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === ".xml")) {
      const document = parser.parse(fs.readFileSync(path.join(directory, file.name), "utf8")).document;
      if (String(document?.docType || "").toUpperCase() !== "DP"
        || String(document.parentDocument || "") !== String(parentDocument)) continue;
      const documentId = `${document.companyId}_${document.number}`;
      if (excludeDocumentId && documentId === String(excludeDocumentId)) continue;
      creditNotes.push(document);
    }
  }
  return creditNotes;
}

async function fetchRemoteAdvanceInvoice(document, apiConfig) {
  const response = await axios.get(
    `${apiConfig.url.replace(/\/$/, "")}/advance-invoices/${encodeURIComponent(document.remoteId)}`,
    {
      headers: { Authorization: `Bearer ${apiConfig.key}` },
      timeout: 30000,
    },
  );
  const remoteInvoice = response.data?.data || response.data;
  hasAdvanceInvoicePayments(remoteInvoice);
  return remoteInvoice;
}

async function fetchRemoteInvoice(document, apiConfig) {
  const response = await axios.get(
    `${apiConfig.url.replace(/\/$/, "")}/invoices/${encodeURIComponent(document.remoteId)}`,
    {
      headers: { Authorization: `Bearer ${apiConfig.key}` },
      timeout: 30000,
    },
  );
  return response.data?.data || response.data;
}

async function addRemoteAdvanceInvoiceStatus(document) {
  if (String(document.docType || "").toUpperCase() !== "ZP" || !document.remoteId) return;
  try {
    const apiConfig = getApiConfig(document.companyId);
    if (!apiConfig) throw new Error("Pre firmu nie je nastavené API Fakturuj.si.");
    const remoteInvoice = await fetchRemoteAdvanceInvoice(document, apiConfig);
    const remotePaymentsTotal = remoteInvoice.payments.reduce(
      (total, payment) => total + Math.max(0, Number(payment.amount) || 0),
      0,
    );
    const localPaidTotal = Number(document.paidTotal) || 0;
    const paidTotal = Math.max(localPaidTotal, remotePaymentsTotal);
    const requestedAmount = parseDocumentAmount(
      remoteInvoice.sumToPay ?? document.summary?.advanceRequested ?? document.summary?.grandTotal,
    );
    const remoteState = String(remoteInvoice.state || "").toUpperCase();

    document.remotePaymentStatusVerified = true;
    document.remotePaymentStatusError = "";
    document.remotePaymentsReceived = hasAdvanceInvoicePayments(remoteInvoice);
    document.remoteTaxDocumentMayExist = canIssueAdvancePaymentTaxDocument(document.companySnapshot)
      && (remotePaymentsTotal > 0 || remoteState === "PAID");
    document.remotePaymentCount = remoteInvoice.payments.length;
    document.remotePaidTotal = remotePaymentsTotal;
    document.paidTotal = paidTotal;
    document.remainingAmount = Math.max(0, Number((requestedAmount - paidTotal).toFixed(2)));
    if (remoteState) document.remoteStatus = remoteState;
    if (["PAID", "CONVERTED_TO_INVOICE"].includes(remoteState)) document.isPaid = true;
    else if (remotePaymentsTotal > 0) document.isPaid = document.remainingAmount <= 0.001;
  } catch (error) {
    document.remotePaymentStatusVerified = false;
    document.remotePaymentStatusError = error.message;
    document.remotePaymentsReceived = false;
  }
}

async function getAdvanceInvoiceStatePaymentOptions(document, state) {
  const paymentSummary = await documentStore.getAdvancePaymentSummary(
    document.companyId,
    document.number,
  );
  const hasLocalPayments = paymentSummary.paymentCount > 0 || paymentSummary.paidTotal > 0;
  if (!hasLocalPayments) return {};

  const invoiceTotal = Number(paymentSummary.invoiceTotal) > 0
    ? Number(paymentSummary.invoiceTotal)
    : documentStore.getAdvanceInvoiceTotal(document);
  const paymentState = getAdvanceInvoicePaymentState(
    paymentSummary.paidTotal,
    invoiceTotal,
  );
  if (paymentState !== state) {
    return {
      error: {
        status: 409,
        error: "Stav zálohovej faktúry musí zodpovedať evidovaným platbám. Pri čiastočnej úhrade použite „Čiastočne zaplatená“ a po úplnej úhrade „Zaplatená“.",
      },
    };
  }
  if (state !== "PAID") return {};

  const payments = await documentStore.listAdvancePayments(
    document.companyId,
    document.number,
  );
  const paidAt = getAdvanceInvoicePaidAt(payments, invoiceTotal);
  if (!paidAt) {
    return {
      error: {
        status: 409,
        error: "Dátum úplnej úhrady zálohovej faktúry sa nepodarilo určiť z evidovaných platieb.",
      },
    };
  }
  return { paidAt };
}

async function validateAdvanceInvoiceReset(document, req) {
  const paymentSummary = await documentStore.getAdvancePaymentSummary(
    document.companyId,
    document.number,
  );
  const hasLocalPayments = paymentSummary.paymentCount > 0 || paymentSummary.paidTotal > 0;
  const admin = isAdminRequest(req);
  const localStateError = getAdvanceInvoiceStateChangeError(
    document.remoteStatus,
    "CREATED",
    admin,
    hasLocalPayments,
  );
  if (localStateError) return { error: localStateError };

  const apiConfig = getApiConfig(document.companyId);
  if (!apiConfig) {
    return { error: { status: 400, error: "Pre túto firmu nie je nastavené API Fakturuj.si." } };
  }
  const remoteInvoice = await fetchRemoteAdvanceInvoice(document, apiConfig);
  const hasRemotePayments = hasAdvanceInvoicePayments(remoteInvoice);
  const remoteState = String(remoteInvoice.state || "").toUpperCase();
  const remoteStateError = getAdvanceInvoiceStateChangeError(
    remoteState,
    "CREATED",
    admin,
    hasLocalPayments || hasRemotePayments,
  );
  if (remoteStateError) return { error: remoteStateError };
  if (remoteState !== "SENT") {
    return {
      error: {
        status: 409,
        error: "Stav zálohovej faktúry vo Fakturuj.si sa zmenil. Obnovte doklad a skúste znova.",
      },
    };
  }
  return { apiConfig, remoteInvoice };
}

function formatEuro(value) {
  return `${Number(value || 0).toFixed(2)} €`;
}

function getAdvanceInvoiceTaxItems(advanceDoc) {
  let items = advanceDoc.items?.item || [];
  if (!Array.isArray(items)) items = [items];
  if (items.length === 0) {
    throw new documentStore.DocumentStoreError("Zálohová faktúra neobsahuje položky na výpočet DPH.");
  }

  const taxItems = items.flatMap((item) => {
    const isGrouped = item?.isGrouped === true || String(item?.isGrouped).toLowerCase() === "true";
    if (!isGrouped) return [item];
    if (!item.originalItems) {
      throw new documentStore.DocumentStoreError("Skryté položky zálohovej faktúry chýbajú.");
    }
    let originals = item.originalItems;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (originals && typeof originals === "object" && !Array.isArray(originals) && originals["#text"] !== undefined) {
        originals = originals["#text"];
      }
      if (typeof originals !== "string") break;
      try {
        originals = JSON.parse(originals);
      } catch {
        throw new documentStore.DocumentStoreError("Skryté položky zálohovej faktúry nie sú čitateľné.");
      }
    }
    if (originals && typeof originals === "object" && !Array.isArray(originals) && originals.item !== undefined) {
      originals = originals.item;
    }
    if (!Array.isArray(originals)) originals = [originals];
    if (!originals.length || originals.some((original) => !original || typeof original !== "object")) {
      throw new documentStore.DocumentStoreError("Skryté položky zálohovej faktúry chýbajú.");
    }
    return originals.map((original) => ({
      quantity: original.quantity ?? original.qty ?? 1,
      price: original.price ?? original.unitPrice ?? 0,
      discount: original.discount ?? 0,
      vat: original.vat ?? original.vatRate ?? 0,
      total: original.total ?? original.lineTotal ?? "0.00 €",
    }));
  });
  let totalWeight = 0;
  for (const item of taxItems) {
    const rawRate = Number(item.vat ?? item.vatRate ?? 0);
    const discount = Number(item.discount ?? 0);
    if (!Number.isFinite(rawRate) || rawRate < 0 || !Number.isFinite(discount) || discount < 0 || discount > 100) {
      throw new documentStore.DocumentStoreError("Položka zálohovej faktúry má neplatnú sadzbu DPH alebo zľavu.");
    }
    const listedGross = parseDocumentAmount(item.total ?? item.lineTotal);
    const calculatedGross = Number(item.quantity ?? item.qty ?? 0)
      * parseDocumentAmount(item.price ?? item.unitPrice)
      * (1 - discount / 100)
      * (1 + rawRate / 100);
    totalWeight += Math.max(0, listedGross > 0 ? listedGross : calculatedGross);
  }
  if (totalWeight <= 0) {
    throw new documentStore.DocumentStoreError("Položky zálohovej faktúry nemajú kladnú hodnotu na rozdelenie platby.");
  }
  return taxItems;
}

function buildAdvancePaymentTaxDocument(advanceDoc, payment, number, vatPayer) {
  const sourceItems = getAdvanceInvoiceTaxItems(advanceDoc);

  const groups = new Map();
  for (const item of sourceItems) {
    const rate = vatPayer ? Math.max(0, Number(item.vat) || 0) : 0;
    const quantity = Number(item.quantity) || 0;
    const price = parseDocumentAmount(item.price);
    const discount = Math.min(100, Math.max(0, Number(item.discount) || 0));
    const listedGross = parseDocumentAmount(item.total);
    const gross = listedGross > 0
      ? listedGross
      : quantity * price * (1 - discount / 100) * (1 + rate / 100);
    const key = String(rate);
    const group = groups.get(key) || { rate, weight: 0 };
    group.weight += Math.max(0, gross);
    groups.set(key, group);
  }

  const taxGroups = [...groups.values()];
  const rawTotalWeight = taxGroups.reduce((total, group) => total + group.weight, 0);
  const totalWeight = rawTotalWeight;
  const lastWeightedGroup = taxGroups.reduce((last, group, index) => group.weight > 0 ? index : last, -1);
  let allocatedCents = 0;
  const amountCents = Math.round(payment.amount * 100);
  const items = taxGroups.map((group, index) => {
    const share = group.weight / totalWeight;
    const grossCents = group.weight === 0
      ? 0
      : index === lastWeightedGroup
        ? amountCents - allocatedCents
        : Math.round(amountCents * share);
    allocatedCents += grossCents;
    const gross = grossCents / 100;
    const net = vatPayer && group.rate > 0
      ? Math.round((gross / (1 + group.rate / 100)) * 100) / 100
      : gross;
    const vat = Math.round((gross - net) * 100) / 100;
    return {
      code: "",
      description: `Prijatá platba k zálohovej faktúre ${advanceDoc.number}`,
      quantity: "1",
      unit: "ks",
      price: net.toFixed(2),
      discount: "0",
      vat: String(group.rate),
      vatAmount: formatEuro(vat),
      total: formatEuro(gross),
    };
  });

  const subtotal = items.reduce((total, item) => total + parseDocumentAmount(item.price), 0);
  const vatTotal = items.reduce((total, item) => total + parseDocumentAmount(item.vatAmount), 0);
  const issueDate = new Date().toISOString().slice(0, 10);
  const taxDocument = {
    number,
    docType: "DDP",
    type: "Daňový doklad k prijatej platbe",
    date: new Date().toISOString(),
    issueDate,
    deliveryDate: payment.paymentDate,
    validUntil: null,
    paymentDate: payment.paymentDate,
    paymentAmount: payment.amount,
    advanceInvoiceNumber: advanceDoc.number,
    variableSymbol: advanceDoc.variableSymbol || String(advanceDoc.number).replace(/\D/g, ""),
    paymentRecordId: payment.id,
    paymentRequestId: payment.requestId,
    parentDocument: `${advanceDoc.companyId}_${advanceDoc.number}`,
    companyId: advanceDoc.companyId,
    clientId: advanceDoc.clientId,
    currency: advanceDoc.currency || "EUR",
    companySnapshot: advanceDoc.companySnapshot,
    clientSnapshot: advanceDoc.clientSnapshot,
    showFinalRecipient: advanceDoc.showFinalRecipient,
    items: { item: items },
    summary: {
      subtotal: formatEuro(subtotal),
      discountTotal: formatEuro(0),
      vatTotal: formatEuro(vatTotal),
      grandTotal: formatEuro(payment.amount),
    },
    isLocked: true,
    isPaid: false,
    createdBy: advanceDoc.createdBy || "Neznámy",
    remoteStatus: "CREATED",
  };
  return taxDocument;
}

function persistAdvancePaymentTaxDocument(advanceDoc, payment, number, vatPayer) {
  const safeNumber = String(number).replace(/\//g, "-");
  const taxDocumentId = `${advanceDoc.companyId}_${number}`;
  if (!getFilePath(taxDocumentId)) {
    const taxDocument = buildAdvancePaymentTaxDocument(advanceDoc, payment, number, vatPayer);
    taxDocument.accountingYear = normalizeAccountingYear(
      advanceDoc.accountingYear,
      taxDocument.issueDate.slice(0, 4),
    );
    const taxDocYear = taxDocument.accountingYear;
    const taxDocDir = path.join(dataDir, "documents", taxDocYear);
    if (!fs.existsSync(taxDocDir)) fs.mkdirSync(taxDocDir, { recursive: true });
    fs.writeFileSync(
      path.join(taxDocDir, `${advanceDoc.companyId}_${safeNumber}.xml`),
      new XMLBuilder({ format: true }).build({ document: taxDocument }),
    );
  }
  return taxDocumentId;
}

// --- AUTENTIFIKÁCIA ---
app.post("/api/auth/login", (req, res) => {
  delete req.session.adminUnlockedUntil;
  const { username, password } = req.body;
  if (!username) return res.status(401).json({ success: false, message: "Zadajte používateľské meno." });

  const adminUser = process.env.ADMIN_USERNAME || "admin"; 
  if (username.toLowerCase() === adminUser.toLowerCase() && password === process.env.ADMIN_PASSWORD) {
    req.session.loggedIn = true;
    req.session.user = { name: "Administrátor", isAdmin: true };
    return res.json({ success: true, user: req.session.user });
  }

  const userSettings = runtimeSettings.users || {};
  const userKeys = Object.keys(process.env).filter(k => k.startsWith("USER_") && k.endsWith("_PASSWORD"));
  
  for (const key of userKeys) {
    if (process.env[key] === password) {
      const userKey = key.replace("_PASSWORD", "");
      const userInfo = userSettings[userKey] || {};
      const validUsernames = [
        userInfo.nickname ? userInfo.nickname.toLowerCase() : "",
        userInfo.name ? userInfo.name.toLowerCase() : "",
        userKey.toLowerCase()
      ].filter(Boolean);

      if (validUsernames.includes(username.toLowerCase())) {
        req.session.loggedIn = true;
        req.session.user = { name: userInfo.name || userKey, nickname: userInfo.nickname || "", isAdmin: false, key: userKey };
        return res.json({ success: true, user: req.session.user });
      } else {
        return res.status(401).json({ success: false, message: "Heslo je správne, ale používateľské meno nesedí." });
      }
    }
  }
  res.status(401).json({ success: false, message: "Nesprávne prihlasovacie údaje." });
});

app.get("/api/auth/status", (req, res) => {
  if (req.session.loggedIn && req.session.user && req.session.user.key) {
    try {
      const userSettings = runtimeSettings.users || {};
      const uKey = req.session.user.key;
      if (userSettings[uKey]) {
        req.session.user.contactPerson = userSettings[uKey].contactPerson || "";
        req.session.user.phone = userSettings[uKey].phone || "";
        req.session.user.email = userSettings[uKey].email || "";
        if (userSettings[uKey].name) req.session.user.name = userSettings[uKey].name;
      }
    } catch (e) {}
  }
  res.json({
    loggedIn: !!req.session.loggedIn,
    user: req.session.user || null,
    adminUnlockedUntil: getAdminUnlockExpiry(req),
  });
});

function requireHelpLogin(req, res, next) {
  if (req.session.loggedIn && req.session.user) return next();
  return res.status(401).json({ error: "Najprv sa prihláste." });
}

function receiveHelpImageUpload(req, res, next) {
  helpImageUpload.single("image")(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.code === "LIMIT_FILE_SIZE";
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge
        ? "Obrázok môže mať najviac 5 MB."
        : "Nahratie obrázka sa nepodarilo.",
    });
  });
}

app.get("/api/help/articles", requireHelpLogin, async (req, res) => {
  try {
    res.json({ articles: await helpStore.listArticles() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/help/articles/:id/image", requireHelpLogin, async (req, res) => {
  try {
    const image = await helpStore.getArticleImage(req.params.id);
    if (!image) return res.status(404).json({ error: "Fotografia článku sa nenašla." });
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.mimeType)) {
      return res.status(500).json({ error: "Fotografia článku má nepodporovaný formát." });
    }
    res.set("Content-Type", image.mimeType);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "private, no-store");
    res.send(image.buffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/help/articles", requireHelpLogin, receiveHelpImageUpload, async (req, res) => {
  try {
    const author = req.session.user.name || req.session.user.key || "";
    const article = await helpStore.createArticle(req.body, author, req.file);
    res.status(201).json({ article });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch(
  "/api/help/articles/:id",
  requireHelpLogin,
  receiveHelpImageUpload,
  async (req, res) => {
    try {
      const author = req.session.user.name || req.session.user.key || "";
      const article = await helpStore.updateArticle(req.params.id, req.body, author, {
        image: req.file,
        removeImage: req.body.removeImage === "true",
      });
      if (!article) return res.status(404).json({ error: "Článok Pomoci sa nenašiel." });
      res.json({ article });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  },
);

app.delete("/api/help/articles/:id", requireHelpLogin, async (req, res) => {
  try {
    const deleted = await helpStore.deleteArticle(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Používateľský článok sa nenašiel." });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/help/gallery", requireHelpLogin, async (req, res) => {
  try {
    res.json(await helpStore.listGallery());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/help/gallery/categories", requireHelpLogin, async (req, res) => {
  try {
    const author = req.session.user.name || req.session.user.key || "";
    const category = await helpStore.createGalleryCategory(req.body.name, author);
    res.status(201).json({ category });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/help/gallery/categories/:id", requireHelpLogin, async (req, res) => {
  try {
    const category = await helpStore.updateGalleryCategory(req.params.id, req.body.name);
    if (!category) return res.status(404).json({ error: "Kategória galérie sa nenašla." });
    res.json({ category });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.delete("/api/help/gallery/categories/:id", requireHelpLogin, async (req, res) => {
  try {
    const deleted = await helpStore.deleteGalleryCategory(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Kategória galérie sa nenašla." });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post(
  "/api/help/gallery/images",
  requireHelpLogin,
  receiveHelpImageUpload,
  async (req, res) => {
    try {
      const author = req.session.user.name || req.session.user.key || "";
      const image = await helpStore.createGalleryUpload(req.body, author, req.file);
      res.status(201).json({ image });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  },
);

app.post("/api/help/gallery/links", requireHelpLogin, async (req, res) => {
  try {
    const author = req.session.user.name || req.session.user.key || "";
    const image = await helpStore.createGalleryLink(req.body, author);
    res.status(201).json({ image });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/help/gallery/images/:id/category", requireHelpLogin, async (req, res) => {
  try {
    const updated = await helpStore.updateGalleryImageCategory(
      req.params.id,
      req.body.categoryId,
    );
    if (!updated) return res.status(404).json({ error: "Obrázok v galérii sa nenašiel." });
    res.json({ success: true });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.delete("/api/help/gallery/images/:id", requireHelpLogin, async (req, res) => {
  try {
    const deleted = await helpStore.deleteGalleryImage(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Obrázok v galérii sa nenašiel." });
    res.json({ success: true });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/help/gallery/images/:id/content", requireHelpLogin, async (req, res) => {
  try {
    const image = await helpStore.getGalleryImageContent(req.params.id);
    if (!image) return res.status(404).json({ error: "Obrázok v galérii sa nenašiel." });
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.mimeType)) {
      return res.status(500).json({ error: "Obrázok v galérii má nepodporovaný formát." });
    }
    res.set("Content-Type", image.mimeType);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "private, no-store");
    res.send(image.buffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/auth/verify-admin", (req, res) => {
  if (!req.session.loggedIn) {
    return res.status(401).json({ success: false, message: "Najprv sa prihláste." });
  }
  const expectedPassword = process.env.ADMIN_PASSWORD;
  const expectedUsername = process.env.ADMIN_USERNAME || "admin";
  const username = req.body?.username;
  const password = req.body?.password;
  if (!expectedPassword) {
    return res.status(500).json({
      success: false,
      message: "Administrátorské heslo nie je nastavené v súbore .env.",
    });
  }
  if (hasValidAdminCredentials(username, password, expectedUsername, expectedPassword)) {
    const expiresAt = createAdminUnlockExpiry(
      Date.now(),
      runtimeSettings.adminTimeoutMinutes,
    );
    req.session.adminUnlockedUntil = expiresAt;
    return res.json({ success: true, expiresAt });
  }
  return res.status(401).json({
    success: false,
    message: "Nesprávne administrátorské prihlasovacie meno alebo heslo.",
  });
});

app.post("/api/auth/lock-admin", (req, res) => {
  if (!req.session.loggedIn) {
    return res.status(401).json({ success: false, message: "Najprv sa prihláste." });
  }
  delete req.session.adminUnlockedUntil;
  res.json({ success: true });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      return res.status(500).json({ success: false, error: "Odhlásenie sa nepodarilo." });
    }
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

app.use("/api", (req, res, next) => {
  if (req.session.loggedIn || req.path === "/auth/login" || req.path === "/auth/status"
    || req.path === "/auth/verify-admin" || req.path === "/auth/lock-admin"
    || req.path === "/auth/logout") next();
  else res.status(401).json({ error: "Neautorizovaný prístup" });
});

app.use("/api", (req, res, next) => {
  if (backupRestoreInProgress) {
    return res.status(503).json({
      error: "Prebieha obnova zálohy. Skúste to znova o chvíľu.",
    });
  }
  next();
});

app.use("/api", async (req, res, next) => {
  try {
    const administrator = isAdminRequest(req);
    const pathName = req.path;
    const companyMatch = pathName.match(/^\/companies\/([^/]+)$/);
    let companyId = "";

    if (pathName === "/companies" && req.method === "POST" && !administrator) {
      return res.status(403).json({ error: "Novú firmu môže vytvoriť iba Administrátor." });
    }
    if (pathName.startsWith("/sync/items") && !administrator) {
      return res.status(403).json({ error: "Synchronizáciu položiek s Fakturuj.si môže vykonať iba Administrátor." });
    }
    if (companyMatch && req.method !== "GET") {
      companyId = decodeURIComponent(companyMatch[1]);
    } else if (pathName.startsWith("/expenses")) {
      companyId = req.query.companyId || req.body?.companyId;
    } else if (pathName === "/save-document") {
      companyId = req.body?.data?.companyId;
    } else if (pathName.startsWith("/items/") || pathName === "/items"
      || pathName.startsWith("/sync/clients") || pathName.startsWith("/sync/items")) {
      companyId = req.query.companyId || req.body?.companyId;
    } else if (pathName.startsWith("/documents/")) {
      const documentMatch = pathName.match(/^\/documents\/([^/]+)/);
      if (documentMatch && documentMatch[1] !== "years") {
        const documentId = decodeURIComponent(documentMatch[1]);
        const databaseDocument = await documentStore.getByRouteId(documentId);
        const filePath = databaseDocument ? null : getFilePath(documentId);
        if (databaseDocument || filePath) {
          const document = databaseDocument
            || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
          if (!administrator && !document.companyId) {
            return res.status(403).json({ error: "K tomuto dokumentu nemáte pridelený prístup." });
          }
          companyId = document.companyId;
        }
      }
    } else if (pathName.startsWith("/push-to-fakturuj/") || pathName.startsWith("/send-email/")) {
      const documentId = decodeURIComponent(pathName.split("/").pop());
      const databaseDocument = await documentStore.getByRouteId(documentId);
      const filePath = databaseDocument ? null : getFilePath(documentId);
      if (databaseDocument || filePath) {
        const document = databaseDocument
          || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
        if (!administrator && !document.companyId) {
          return res.status(403).json({ error: "K tomuto dokumentu nemáte pridelený prístup." });
        }
        companyId = document.companyId;
      }
    } else if (pathName === "/clients" && req.method === "POST" && !administrator) {
      const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
      if (allowedCompanyIds.length === 0) {
        return res.status(403).json({ error: "Administrátor vám zatiaľ nepridelil žiadnu firmu." });
      }
      const requestedIds = normalizeCompanyIds(req.body?.allowedCompanies);
      if (requestedIds.some((id) => !allowedCompanyIds.includes(id))) {
        return res.status(403).json({ error: "Klienta možno priradiť iba k vašim firmám." });
      }
      req.body.allowedCompanies = requestedIds.length > 0 ? requestedIds : allowedCompanyIds;
      req.body = filterClientRequestFields(req.body);
    } else if (pathName.startsWith("/clients/") && req.method !== "GET" && !administrator) {
      const clientId = decodeURIComponent(pathName.slice("/clients/".length));
      const client = (await appDataStore.getClients())
        .find((entry) => String(entry.id) === clientId);
      const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
      if (!client || !canAccessClient(client, allowedCompanyIds)) {
        return res.status(403).json({ error: "K tomuto klientovi nemáte prístup." });
      }
      if (req.method === "PUT" && req.body?.allowedCompanies !== undefined) {
        const requestedIds = normalizeCompanyIds(req.body.allowedCompanies);
        if (requestedIds.some((id) => !allowedCompanyIds.includes(id))) {
          return res.status(403).json({ error: "Klienta možno priradiť iba k vašim firmám." });
        }
        const clientCompanyIds = normalizeCompanyIds(client.allowedCompanies);
        if (clientCompanyIds.length === 0) {
          req.body.allowedCompanies = [];
        } else {
          const hiddenCompanyIds = clientCompanyIds
            .filter((id) => !allowedCompanyIds.includes(id));
          const visibleCompanyIds = requestedIds.length > 0 ? requestedIds : allowedCompanyIds;
          req.body.allowedCompanies = [...new Set([...visibleCompanyIds, ...hiddenCompanyIds])];
        }
      }
      req.body = filterClientRequestFields(req.body);
    }

    if (companyId && !administrator && !hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K tejto firme nemáte pridelený prístup." });
    }
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- NASTAVENIA A SYSTÉM ---
function requireBackupAdministrator(req, res) {
  if (isAdminRequest(req)) return true;
  res.status(403).json({ error: "Zálohy a obnovu môže používať iba odomknutý Administrátor." });
  return false;
}

function temporaryBackupPath(extension = ".fktbackup") {
  return path.join(os.tmpdir(), `fakturka-backup-${crypto.randomUUID()}${extension}`);
}

function backupOAuthRedirectUri(req) {
  if (process.env.BACKUP_OAUTH_REDIRECT_URI) {
    return process.env.BACKUP_OAUTH_REDIRECT_URI.trim();
  }
  const host = req.get("host");
  const protocol = String(req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim();
  if (!host || !["http", "https"].includes(protocol)) {
    throw new Error("Nepodarilo sa určiť verejnú OAuth návratovú adresu.");
  }
  return `${protocol}://${host}/api/backups/cloud/callback`;
}

function cleanTemporaryFile(filePath) {
  if (!filePath) return;
  fs.rm(filePath, { force: true }, (error) => {
    if (error) console.error(`Dočasný súbor ${filePath} sa nepodarilo odstrániť: ${error.message}`);
  });
}

function createTemporaryBackupDownload(filePath, fileName) {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + 30 * 60 * 1000;
  const timer = setTimeout(() => {
    pendingBackupDownloads.delete(token);
    cleanTemporaryFile(filePath);
  }, 30 * 60 * 1000);
  timer.unref();
  pendingBackupDownloads.set(token, { filePath, fileName, expiresAt, timer });
  return { token, fileName };
}

function removePendingBackupSet(backupId) {
  const backupSet = pendingBackupSets.get(backupId);
  if (!backupSet) return;
  clearTimeout(backupSet.timer);
  pendingBackupSets.delete(backupId);
  for (const [token, download] of pendingBackupSetDownloads) {
    if (download.backupId === backupId) pendingBackupSetDownloads.delete(token);
  }
  fs.rm(backupSet.directory, { recursive: true, force: true }, (error) => {
    if (error) console.error(`Dočasnú zálohovaciu sadu sa nepodarilo odstrániť: ${error.message}`);
  });
}

function registerBackupSetDownloads(backupSet) {
  backupSet.timer = setTimeout(() => removePendingBackupSet(backupSet.backupId), 2 * 60 * 60 * 1000);
  backupSet.timer.unref();
  pendingBackupSets.set(backupSet.backupId, backupSet);
  return backupSet.artifacts.map((artifact) => {
    const token = crypto.randomBytes(32).toString("hex");
    pendingBackupSetDownloads.set(token, {
      backupId: backupSet.backupId,
      component: artifact.component,
      index: artifact.index || null,
    });
    return {
      component: artifact.component,
      index: artifact.index || null,
      fileName: artifact.fileName,
      size: Number.isFinite(artifact.size) ? artifact.size : null,
      downloadUrl: `/api/backups/download/${token}`,
    };
  });
}

function registerBackupUpload(file) {
  const token = crypto.randomBytes(32).toString("hex");
  const timer = setTimeout(() => {
    const pending = pendingBackupUploads.get(token);
    pendingBackupUploads.delete(token);
    if (pending) cleanTemporaryFile(pending.filePath);
  }, 6 * 60 * 60 * 1000);
  timer.unref();
  pendingBackupUploads.set(token, {
    filePath: file.path,
    fileName: path.basename(file.originalname || ""),
    timer,
  });
  return token;
}

function removeBackupUpload(token) {
  const pending = pendingBackupUploads.get(token);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingBackupUploads.delete(token);
  cleanTemporaryFile(pending.filePath);
}

function summarizeVerifiedBackup({ manifest, database }) {
  return {
    createdAt: manifest.createdAt,
    scope: manifest.scope,
    companyId: manifest.companyId || null,
    companyName: manifest.companyName || null,
    databaseTableCount: Object.keys(database).length,
    databaseRowCount: Object.values(database)
      .reduce((total, table) => total + table.rows.length, 0),
    dataFileCount: manifest.dataFiles.length,
    dataSize: manifest.dataSize,
  };
}

function receiveBackupUpload(req, res, next) {
  backupUpload.single("backup")(req, res, (error) => {
    if (!error) return next();
    const status = error instanceof multer.MulterError
      ? error.code === "LIMIT_FILE_SIZE" ? 413 : 400
      : 500;
    res.status(status).json({
      error: status === 413
        ? "Súbor zálohy prekračuje limit 2 GB."
        : error.message,
    });
  });
}

app.get("/api/backups/companies", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  try {
    const companies = await appDataStore.getCompanies();
    res.json(companies.map(({ id, name }) => ({ id: String(id), name: String(name || id) })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/backups/config", (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  res.json({ format: backupFormat });
});

app.post("/api/backups/fakturuj/check", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  const companyId = String(req.body?.companyId || "").trim();
  if (!companyId) {
    return res.status(400).json({ error: "Vyberte firmu, ktorej doklady chcete skontrolovať." });
  }
  try {
    const company = await appDataStore.getCompany(companyId);
    if (!company) return res.status(404).json({ error: "Vybraná firma neexistuje." });
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) {
      return res.status(409).json({
        error: "Pre túto firmu nie je nastavené alebo povolené API Fakturuj.si.",
      });
    }
    const documents = (await documentStore.listRemoteDocuments())
      .filter((document) => String(document.companyId) === companyId);
    const checks = await checkRemoteDocuments(documents, apiConfig);
    const counts = {
      exists: 0,
      missing: 0,
      error: 0,
      unsupported: 0,
      not_linked: 0,
    };
    const results = documents.map((document, index) => {
      const check = checks[index];
      counts[check.status] += 1;
      return {
        number: document.number,
        type: document.docType,
        remoteNumber: document.remoteNumber,
        remoteId: document.remoteId,
        issueDate: document.issueDate,
        status: check.status,
        detail: check.error || null,
      };
    });
    res.json({
      success: true,
      companyName: company.name || companyId,
      results,
      counts,
    });
  } catch (error) {
    console.error(`Kontrola dokladov firmy ${companyId} vo Fakturuj.si zlyhala: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/backups/create", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupFormat !== "fktbackup") {
    return res.status(409).json({ error: "Aktívny formát záloh je ZIP." });
  }
  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah zálohy." });
  }
  const scope = req.body.scope;
  const companyId = scope === "COMPANY" ? String(req.body?.companyId || "").trim() : null;
  let companyName = companyId;
  let outputPath;
  try {
    if (scope === "COMPANY" && !companyId) {
      return res.status(400).json({ error: "Pre firemnú zálohu vyberte firmu." });
    }
    if (scope === "COMPANY") {
      const company = await appDataStore.getCompany(companyId);
      if (!company) return res.status(404).json({ error: "Vybraná firma neexistuje." });
      companyName = company.name || companyId;
    }

    outputPath = temporaryBackupPath();
    const { manifest } = await backupService.createBackupArchive({
      pool: getPool(),
      dataDirectory: dataDir,
      outputPath,
      encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
      scope,
      companyId,
      companyName,
      includeCredentials: req.body?.includeCredentials === true,
    });
    const datePart = new Date(manifest.createdAt)
      .toISOString()
      .slice(0, 19)
      .replace("T", "_")
      .replace(/:/g, "-");
    const suffix = scope === "COMPANY"
      ? `firma-${companyId.replace(/[^A-Za-z0-9._-]/g, "_")}`
      : "kompletna";
    const download = createTemporaryBackupDownload(
      outputPath,
      `fakturka-zaloha-${suffix}-${datePart}Z.fktbackup`,
    );
    outputPath = null;
    res.json({
      success: true,
      fileName: download.fileName,
      downloadUrl: `/api/backups/download/${download.token}`,
      createdAt: manifest.createdAt,
    });
  } catch (error) {
    cleanTemporaryFile(outputPath);
    console.error(`Vytvorenie zálohy zlyhalo: ${error.message}`);
    if (!res.headersSent) res.status(500).json({ error: error.message });
  }
});

app.post("/api/backups/create-set", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupFormat !== "zip") {
    return res.status(409).json({ error: "Aktívny formát záloh je FKTBACKUP." });
  }
  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah zálohy." });
  }
  const scope = req.body.scope;
  const companyId = scope === "COMPANY" ? String(req.body?.companyId || "").trim() : null;
  try {
    if (scope === "COMPANY" && !companyId) {
      return res.status(400).json({ error: "Pre firemnú zálohu vyberte firmu." });
    }
    const company = scope === "COMPANY"
      ? await appDataStore.getCompany(companyId)
      : null;
    if (scope === "COMPANY" && !company) {
      return res.status(404).json({ error: "Vybraná firma neexistuje." });
    }
    const backupSet = await backupSetService.createBackupSet({
      pool: getPool(),
      dataDirectory: dataDir,
      scope,
      companyId,
      companyName: company?.name || companyId,
      includeCredentials: req.body?.includeCredentials === true,
    });
    const artifacts = registerBackupSetDownloads(backupSet);
    res.json({
      success: true,
      backupId: backupSet.backupId,
      createdAt: backupSet.createdAt,
      scope: backupSet.scope,
      dataSize: backupSet.manifest.dataSize,
      artifacts,
    });
  } catch (error) {
    console.error(`Vytvorenie zálohovacej sady zlyhalo: ${error.message}`);
    if (!res.headersSent) res.status(500).json({ error: error.message });
  }
});

app.get("/api/backups/download/:token", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  const token = String(req.params.token || "");
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return res.status(404).json({ error: "Záloha sa nenašla alebo jej odkaz vypršal." });
  }
  const setDownload = pendingBackupSetDownloads.get(token);
  if (setDownload) {
    const backupSet = pendingBackupSets.get(setDownload.backupId);
    if (!backupSet) {
      pendingBackupSetDownloads.delete(token);
      return res.status(404).json({ error: "Zálohovacia sada vypršala. Vytvorte ju znova." });
    }
    let filePath;
    let cleanAfterDownload = false;
    try {
      if (setDownload.component === "database") {
        filePath = backupSet.artifacts.find(({ component }) => component === "database")?.path;
      } else {
        filePath = temporaryBackupPath(".zip");
        await backupSetService.createBackupDataPart(
          backupSet,
          setDownload.index,
          filePath,
        );
        cleanAfterDownload = true;
      }
      const artifact = backupSet.artifacts.find((item) => (
        item.component === setDownload.component && item.index === setDownload.index
      )) || backupSet.artifacts.find(({ component }) => component === "database");
      if (!filePath || !artifact) throw new Error("Súbor zálohy sa nenašiel.");
      res.setHeader("Cache-Control", "no-store");
      res.download(filePath, artifact.fileName, (error) => {
        if (cleanAfterDownload) cleanTemporaryFile(filePath);
        if (error) console.error(`Stiahnutie časti zálohy zlyhalo: ${error.message}`);
      });
    } catch (error) {
      if (cleanAfterDownload) cleanTemporaryFile(filePath);
      console.error(`Príprava časti zálohy zlyhala: ${error.message}`);
      if (!res.headersSent) res.status(500).json({ error: error.message });
    }
    return;
  }
  const pending = pendingBackupDownloads.get(token);
  if (!pending || pending.expiresAt <= Date.now()) {
    if (pending) {
      clearTimeout(pending.timer);
      pendingBackupDownloads.delete(token);
      cleanTemporaryFile(pending.filePath);
    }
    return res.status(404).json({ error: "Záloha sa nenašla alebo jej odkaz vypršal." });
  }
  pendingBackupDownloads.delete(token);
  clearTimeout(pending.timer);
  res.setHeader("Cache-Control", "no-store");
  res.download(pending.filePath, pending.fileName, (error) => {
    cleanTemporaryFile(pending.filePath);
    if (error) console.error(`Stiahnutie zálohy zlyhalo: ${error.message}`);
  });
});

app.post("/api/backups/restore", (req, res, next) => {
  if (!requireBackupAdministrator(req, res)) return;
  next();
}, receiveBackupUpload, async (req, res) => {
  if (backupRestoreInProgress || backupVerificationInProgress) {
    cleanTemporaryFile(req.file?.path);
    return res.status(409).json({ error: "Prebieha obnova alebo overovanie zálohy." });
  }
  if (!req.file) return res.status(400).json({ error: "Vyberte súbor zálohy." });

  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    cleanTemporaryFile(req.file.path);
    return res.status(400).json({ error: "Vyberte platný rozsah obnovy." });
  }
  const scope = req.body?.scope === "COMPANY" ? "COMPANY" : "FULL";
  const companyId = req.body?.companyId ? String(req.body.companyId).trim() : null;
  const confirmation = String(req.body?.confirmation || "");
  if (confirmation !== (scope === "COMPANY" ? "OBNOVIŤ FIRMU" : "OBNOVIŤ CELÚ ZÁLOHU")) {
    cleanTemporaryFile(req.file.path);
    return res.status(400).json({ error: "Potvrdzovací text nesúhlasí. Obnova nebola vykonaná." });
  }

  backupRestoreInProgress = true;
  try {
    const result = await backupService.restoreBackupArchive({
      pool: getPool(),
      dataDirectory: dataDir,
      archivePath: req.file.path,
      encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
      scope,
      companyId,
    });
    runtimeSettings = await appDataStore.getSettings(defaultSettings);
    res.json({
      success: true,
      message: result.scope === "FULL"
        ? "Úplná obnova databázy a súborov bola dokončená."
        : `Obnova údajov firmy ${result.companyId} bola dokončená.`,
      scope: result.scope,
      companyId: result.companyId || null,
    });
  } catch (error) {
    console.error(`Obnova zálohy zlyhala: ${error.message}`);
    res.status(400).json({ error: error.message });
  } finally {
    backupRestoreInProgress = false;
    cleanTemporaryFile(req.file.path);
  }
});

app.post("/api/backups/restore-part", (req, res, next) => {
  if (!requireBackupAdministrator(req, res)) return;
  next();
}, receiveBackupUpload, (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Vyberte súbor zálohy." });
  const fileName = path.basename(req.file.originalname || "");
  if (!/\.(zip|fktdb|fktpart|fktbackup)$/i.test(fileName)) {
    cleanTemporaryFile(req.file.path);
    return res.status(400).json({ error: "Nepodporovaný typ súboru zálohy." });
  }
  res.json({
    success: true,
    token: registerBackupUpload({ ...req.file, originalname: fileName }),
    fileName,
    size: req.file.size,
  });
});

app.delete("/api/backups/restore-part/:token", (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  const token = String(req.params.token || "");
  removeBackupUpload(token);
  res.json({ success: true });
});

app.post("/api/backups/verify-set", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupRestoreInProgress || backupVerificationInProgress) {
    return res.status(409).json({ error: "Prebieha obnova alebo overovanie zálohy." });
  }
  const tokens = Array.isArray(req.body?.uploadTokens)
    ? [...new Set(req.body.uploadTokens.map(String))]
    : [];
  if (tokens.length === 0 || tokens.length > 121) {
    return res.status(400).json({ error: "Vyberte súbor zálohy alebo celú zálohovaciu sadu." });
  }
  const uploads = tokens.map((token) => pendingBackupUploads.get(token));
  if (uploads.some((upload) => !upload)) {
    return res.status(400).json({ error: "Niektorý nahratý súbor vypršal. Vyberte súbory znova." });
  }

  backupVerificationInProgress = true;
  try {
    const databaseUploads = uploads.filter(({ fileName }) => (
      /\.fktdb$/i.test(fileName) || /-parts-\d{4}-database\.zip$/i.test(fileName)
    ));
    const legacyUploads = uploads.filter(({ fileName }) => /\.fktbackup$/i.test(fileName));
    const dataUploads = uploads.filter(({ fileName }) => (
      /\.fktpart$/i.test(fileName) || /-data-\d{4}-of-\d{4}\.zip$/i.test(fileName)
    ));
    let verified;
    if (legacyUploads.length === 1 && uploads.length === 1) {
      verified = await backupService.verifyBackupArchive({
        archivePath: legacyUploads[0].filePath,
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
      });
    } else {
      if (databaseUploads.length !== 1 || legacyUploads.length > 0
        || databaseUploads.length + dataUploads.length !== uploads.length) {
        throw new Error("Vyberte jeden databázový súbor a všetky dátové časti z rovnakej sady.");
      }
      verified = await backupSetService.verifyBackupSet({
        dataDirectory: dataDir,
        databaseArchivePath: databaseUploads[0].filePath,
        dataPartPaths: dataUploads.map(({ filePath }) => filePath),
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
      });
    }
    res.json({
      success: true,
      message: "Kontrola integrity a úplnosti zálohy prešla úspešne. Databáza ani súbory aplikácie sa nezmenili.",
      ...summarizeVerifiedBackup(verified),
    });
  } catch (error) {
    console.error(`Overenie zálohy zlyhalo: ${error.message}`);
    res.status(400).json({ error: error.message });
  } finally {
    backupVerificationInProgress = false;
    tokens.forEach(removeBackupUpload);
  }
});

app.post("/api/backups/restore-set", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupRestoreInProgress || backupVerificationInProgress) {
    return res.status(409).json({ error: "Prebieha obnova alebo overovanie zálohy." });
  }
  const tokens = Array.isArray(req.body?.uploadTokens)
    ? [...new Set(req.body.uploadTokens.map(String))]
    : [];
  if (tokens.length === 0 || tokens.length > 121) {
    return res.status(400).json({ error: "Vyberte súbor FKTBACKUP alebo databázu a všetky dátové časti." });
  }
  const uploads = tokens.map((token) => pendingBackupUploads.get(token));
  if (uploads.some((upload) => !upload)) {
    return res.status(400).json({ error: "Niektorý nahratý súbor vypršal. Vyberte súbory znova." });
  }
  const scope = req.body?.scope;
  if (!["FULL", "COMPANY"].includes(scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah obnovy." });
  }
  const companyId = req.body?.companyId ? String(req.body.companyId).trim() : null;
  const confirmation = String(req.body?.confirmation || "");
  if (confirmation !== (scope === "COMPANY" ? "OBNOVIŤ FIRMU" : "OBNOVIŤ CELÚ ZÁLOHU")) {
    return res.status(400).json({ error: "Potvrdzovací text nesúhlasí. Obnova nebola vykonaná." });
  }
  backupRestoreInProgress = true;
  try {
    const databaseUploads = uploads.filter(({ fileName }) => (
      /\.fktdb$/i.test(fileName) || /-parts-\d{4}-database\.zip$/i.test(fileName)
    ));
    const legacyUploads = uploads.filter(({ fileName }) => /\.fktbackup$/i.test(fileName));
    const dataUploads = uploads.filter(({ fileName }) => (
      /\.fktpart$/i.test(fileName) || /-data-\d{4}-of-\d{4}\.zip$/i.test(fileName)
    ));
    let result;
    if (legacyUploads.length === 1 && uploads.length === 1) {
      result = await backupService.restoreBackupArchive({
        pool: getPool(),
        dataDirectory: dataDir,
        archivePath: legacyUploads[0].filePath,
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
        scope,
        companyId,
      });
    } else {
      if (databaseUploads.length !== 1 || legacyUploads.length > 0
        || databaseUploads.length + dataUploads.length !== uploads.length) {
        throw new Error("Zálohovacia sada neobsahuje databázový ZIP súbor.");
      }
      result = await backupSetService.restoreBackupSet({
        pool: getPool(),
        dataDirectory: dataDir,
        databaseArchivePath: databaseUploads[0].filePath,
        dataPartPaths: dataUploads.map(({ filePath }) => filePath),
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
        scope,
        companyId,
      });
    }
    runtimeSettings = await appDataStore.getSettings(defaultSettings);
    res.json({
      success: true,
      message: result.scope === "FULL"
        ? "Databáza a súbory zálohy boli obnovené."
        : `Obnova údajov firmy ${result.companyId} bola dokončená.`,
      scope: result.scope,
      companyId: result.companyId || null,
    });
  } catch (error) {
    console.error(`Obnova zálohovacej sady zlyhala: ${error.message}`);
    res.status(400).json({ error: error.message });
  } finally {
    backupRestoreInProgress = false;
    tokens.forEach(removeBackupUpload);
  }
});

app.get("/api/backups/cloud", (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  try {
    res.json({
      providers: backupCloudStorage.getStatus(),
      redirectUri: backupOAuthRedirectUri(req),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/backups/cloud/:provider/upload-set", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupFormat !== "zip") {
    return res.status(409).json({ error: "Aktívny formát záloh je FKTBACKUP." });
  }
  if (!["google", "onedrive"].includes(String(req.params.provider))) {
    return res.status(400).json({ error: "Neznáme cloudové úložisko." });
  }
  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah zálohy." });
  }
  const provider = String(req.params.provider);
  const scope = req.body.scope;
  const companyId = scope === "COMPANY" ? String(req.body?.companyId || "").trim() : null;
  let backupSet;
  try {
    if (scope === "COMPANY" && !companyId) {
      return res.status(400).json({ error: "Pre firemnú zálohu vyberte firmu." });
    }
    const company = scope === "COMPANY"
      ? await appDataStore.getCompany(companyId)
      : null;
    if (scope === "COMPANY" && !company) {
      return res.status(404).json({ error: "Vybraná firma neexistuje." });
    }
    backupSet = await backupSetService.createBackupSet({
      pool: getPool(),
      dataDirectory: dataDir,
      scope,
      companyId,
      companyName: company?.name || companyId,
      includeCredentials: req.body?.includeCredentials === true,
    });
    const uploadedFiles = [];
    const databaseArtifact = backupSet.artifacts[0];
    uploadedFiles.push(await backupCloudStorage.upload(
      provider,
      databaseArtifact.path,
      databaseArtifact.fileName,
    ));
    for (const part of backupSet.dataParts) {
      const outputPath = temporaryBackupPath(".zip");
      try {
        const artifact = await backupSetService.createBackupDataPart(
          backupSet,
          part.index,
          outputPath,
        );
        uploadedFiles.push(await backupCloudStorage.upload(
          provider,
          artifact.path,
          artifact.fileName,
        ));
      } finally {
        cleanTemporaryFile(outputPath);
      }
    }
    res.json({
      success: true,
      message: `Databázová záloha a súbory DATA (${backupSet.dataParts.length} častí) boli nahraté do ${provider === "google" ? "Google Drive" : "OneDrive"}.`,
      backupId: backupSet.backupId,
      createdAt: backupSet.createdAt,
      files: uploadedFiles,
    });
  } catch (error) {
    console.error(`Nahratie zálohovacej sady do ${provider} zlyhalo: ${error.message}`);
    if (!res.headersSent) res.status(400).json({ error: error.message });
  } finally {
    if (backupSet) {
      fs.rm(backupSet.directory, { recursive: true, force: true }, (error) => {
        if (error) console.error(`Dočasnú zálohovaciu sadu sa nepodarilo odstrániť: ${error.message}`);
      });
    }
  }
});

app.put("/api/backups/cloud/:provider", (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  try {
    const provider = String(req.params.provider);
    backupCloudStorage.saveProvider(provider, req.body || {});
    res.json({ success: true, message: "Nastavenie cloudového úložiska bolo uložené." });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/backups/cloud/:provider/authorize", (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  try {
    const provider = String(req.params.provider);
    const state = crypto.randomBytes(32).toString("hex");
    const redirectUri = backupOAuthRedirectUri(req);
    req.session.backupOAuth = {
      provider,
      state,
      redirectUri,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
    const authorizationUrl = backupCloudStorage.getAuthorizationUrl(
      provider,
      redirectUri,
      state,
    );
    req.session.save((error) => {
      if (error) return res.status(500).json({ error: "OAuth reláciu sa nepodarilo uložiť." });
      res.json({ authorizationUrl });
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/backups/cloud/callback", async (req, res) => {
  const pending = req.session.backupOAuth;
  delete req.session.backupOAuth;
  const redirectTo = (provider, result, message = "") => {
    const query = new URLSearchParams({ cloud: result, provider });
    if (message) query.set("message", String(message).slice(0, 180));
    res.redirect(`/backup.html?${query}`);
  };
  if (!req.session.loggedIn || !pending
    || pending.expiresAt < Date.now()
    || !req.query.state
    || String(req.query.state) !== pending.state) {
    return redirectTo(pending?.provider || "", "error", "OAuth relácia vypršala alebo nie je platná.");
  }
  if (req.query.error) {
    return redirectTo(pending.provider, "error", req.query.error_description || req.query.error);
  }
  if (typeof req.query.code !== "string") {
    return redirectTo(pending.provider, "error", "OAuth odpoveď neobsahuje autorizačný kód.");
  }
  try {
    await backupCloudStorage.exchangeAuthorizationCode(pending.provider, {
      code: req.query.code,
      redirectUri: pending.redirectUri,
    });
    redirectTo(pending.provider, "connected");
  } catch (error) {
    console.error(`OAuth pripojenie ${pending.provider} zlyhalo: ${error.message}`);
    redirectTo(pending.provider, "error", error.message);
  }
});

app.post("/api/backups/cloud/:provider/upload", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupFormat !== "fktbackup") {
    return res.status(409).json({ error: "Aktívny formát záloh je ZIP." });
  }
  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah zálohy." });
  }
  const provider = String(req.params.provider);
  const scope = req.body.scope;
  const companyId = scope === "COMPANY" ? String(req.body?.companyId || "").trim() : null;
  const outputPath = temporaryBackupPath();
  try {
    if (scope === "COMPANY" && !companyId) {
      return res.status(400).json({ error: "Pre firemnú zálohu vyberte firmu." });
    }
    const company = scope === "COMPANY"
      ? await appDataStore.getCompany(companyId)
      : null;
    if (scope === "COMPANY" && !company) {
      return res.status(404).json({ error: "Vybraná firma neexistuje." });
    }
    const { manifest } = await backupService.createBackupArchive({
      pool: getPool(),
      dataDirectory: dataDir,
      outputPath,
      encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
      scope,
      companyId,
      companyName: company?.name || companyId,
      includeCredentials: req.body?.includeCredentials === true,
    });
    const datePart = new Date(manifest.createdAt)
      .toISOString()
      .slice(0, 19)
      .replace("T", "_")
      .replace(/:/g, "-");
    const nameScope = scope === "COMPANY"
      ? `firma-${companyId.replace(/[^A-Za-z0-9._-]/g, "_")}`
      : "kompletna";
    const fileName = `fakturka-zaloha-${nameScope}-${datePart}Z.fktbackup`;
    const file = await backupCloudStorage.upload(provider, outputPath, fileName);
    res.json({
      success: true,
      message: `${file.name} bola nahratá do ${provider === "google" ? "Google Drive" : "OneDrive"}.`,
      file,
      createdAt: manifest.createdAt,
    });
  } catch (error) {
    console.error(`Nahratie zálohy do ${provider} zlyhalo: ${error.message}`);
    res.status(400).json({ error: error.message });
  } finally {
    cleanTemporaryFile(outputPath);
  }
});

app.get("/api/backups/cloud/:provider/files", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  try {
    const files = await backupCloudStorage.listFiles(String(req.params.provider));
    res.json({ files: groupBackupFiles(files) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/backups/cloud/:provider/restore", async (req, res) => {
  if (!requireBackupAdministrator(req, res)) return;
  if (backupRestoreInProgress || backupVerificationInProgress) {
    return res.status(409).json({ error: "Prebieha obnova alebo overovanie zálohy." });
  }
  if (!["FULL", "COMPANY"].includes(req.body?.scope)) {
    return res.status(400).json({ error: "Vyberte platný rozsah obnovy." });
  }
  const scope = req.body?.scope === "COMPANY" ? "COMPANY" : "FULL";
  const companyId = req.body?.companyId ? String(req.body.companyId).trim() : null;
  const confirmation = String(req.body?.confirmation || "");
  if (confirmation !== (scope === "COMPANY" ? "OBNOVIŤ FIRMU" : "OBNOVIŤ CELÚ ZÁLOHU")) {
    return res.status(400).json({ error: "Potvrdzovací text nesúhlasí. Obnova nebola vykonaná." });
  }
  const backupId = String(req.body?.backupId || "");
  const legacyFileId = String(req.body?.fileId || "");
  if (!backupId && !legacyFileId) {
    return res.status(400).json({ error: "Vyberte cloudovú zálohovaciu sadu." });
  }
  const restoreDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-cloud-restore-"));
  backupRestoreInProgress = true;
  try {
    let result;
    if (legacyFileId) {
      const archivePath = path.join(restoreDirectory, "legacy.fktbackup");
      await backupCloudStorage.download(String(req.params.provider), legacyFileId, archivePath);
      result = await backupService.restoreBackupArchive({
        pool: getPool(),
        dataDirectory: dataDir,
        archivePath,
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
        scope,
        companyId,
      });
    } else {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(backupId)) {
        return res.status(400).json({ error: "Identifikátor zálohovacej sady nie je platný." });
      }
      const files = await backupCloudStorage.listFiles(String(req.params.provider));
      const databaseFile = files.find(({ name }) => (
        new RegExp(`-${backupId}-parts-\\d{4}-database\\.(?:zip|fktdb)$`, "i").test(String(name))
      ));
      const partFiles = files
        .filter(({ name }) => (
          new RegExp(`-${backupId}-data-\\d{4}-of-\\d{4}\\.(?:zip|fktpart)$`, "i")
            .test(String(name))
        ))
        .sort((left, right) => String(left.name).localeCompare(String(right.name)));
      if (!databaseFile) throw new Error("V cloude sa nenašla databázová časť zálohy.");
      const databasePath = path.join(restoreDirectory, "database.zip");
      await backupCloudStorage.download(
        String(req.params.provider),
        databaseFile.id,
        databasePath,
      );
      const dataPartPaths = [];
      for (let index = 0; index < partFiles.length; index += 1) {
        const partPath = path.join(restoreDirectory, `data-${index + 1}.zip`);
        await backupCloudStorage.download(
          String(req.params.provider),
          partFiles[index].id,
          partPath,
        );
        dataPartPaths.push(partPath);
      }
      result = await backupSetService.restoreBackupSet({
        pool: getPool(),
        dataDirectory: dataDir,
        databaseArchivePath: databasePath,
        dataPartPaths,
        encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
        scope,
        companyId,
      });
    }
    runtimeSettings = await appDataStore.getSettings(defaultSettings);
    res.json({
      success: true,
      message: result.scope === "FULL"
        ? "Úplná obnova databázy a súborov bola dokončená."
        : `Obnova údajov firmy ${result.companyId} bola dokončená.`,
      scope: result.scope,
      companyId: result.companyId || null,
    });
  } catch (error) {
    console.error(`Obnova cloudovej zálohy z ${req.params.provider} zlyhala: ${error.message}`);
    res.status(400).json({ error: error.message });
  } finally {
    backupRestoreInProgress = false;
    fs.rm(restoreDirectory, { recursive: true, force: true }, (error) => {
      if (error) console.error(`Dočasné časti cloudovej obnovy sa nepodarilo odstrániť: ${error.message}`);
    });
  }
});

app.get("/api/system/users", (req, res) => {
  if (!isAdminRequest(req)) {
    const userKey = req.session.user?.key;
    return res.json(userKey ? [userKey] : []);
  }
  const keys = Object.keys(process.env).filter(k => k.startsWith("USER_") && k.endsWith("_PASSWORD"));
  res.json(keys.map(k => k.replace("_PASSWORD", "")));
});

app.get("/api/settings", async (req, res) => {
  try {
    const settings = await appDataStore.getSettings(defaultSettings);
    removeLegacyMainUserSettings(settings);
    const companies = await appDataStore.getCompanies();
    const administrator = isAdminRequest(req);
    delete settings.adminPassword;
    if (!administrator) {
      const visibleCompanyIds = new Set(
        filterCompaniesForUser(companies, req.session.user, settings)
          .map((company) => String(company.id)),
      );
      settings.perCompany = Object.fromEntries(
        Object.entries(settings.perCompany || {})
          .filter(([companyId]) => visibleCompanyIds.has(String(companyId))),
      );
      if (!visibleCompanyIds.has(String(settings.defaultCompanyId || ""))) {
        settings.defaultCompanyId = "";
      }
      if (!visibleCompanyIds.has(String(settings.activeCompanyId || ""))) {
        settings.activeCompanyId = "";
      }
      const userKey = req.session.user?.key;
      const currentUserSettings = userKey && settings.users?.[userKey]
        ? { ...settings.users[userKey] }
        : null;
      if (currentUserSettings) delete currentUserSettings.allowedCompanyIds;
      settings.users = userKey && settings.users?.[userKey]
        ? { [userKey]: currentUserSettings }
        : {};
      for (const companySettings of Object.values(settings.perCompany || {})) {
        if (!companySettings || typeof companySettings !== "object") continue;
        delete companySettings.noPeppolSend;
      }
      delete settings.adminTimeoutMinutes;
      delete settings.adminTimeout;
      delete settings.docColorCP;
      delete settings.docColorZP;
      delete settings.docColorPP;
    }
    settings.fakturujApiAvailability = Object.fromEntries(
      companies
        .filter((company) => administrator || hasCompanyAccess(req, company.id))
        .map((company) => [String(company.id), Boolean(getConfiguredApiConfig(company.id))]),
    );
    if (settings.perCompany) {
        for (let compId in settings.perCompany) {
            for (const passwordField of ["smtpPass", "accountantSmtpPass", "imapPass"]) {
                if (settings.perCompany[compId][passwordField]
                  && settings.perCompany[compId][passwordField] !== "********") {
                    settings.perCompany[compId][passwordField] = "********";
                }
            }
        }
    }
    res.json(settings);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/settings", async (req, res) => {
  try {
    const requestedSettings = req.body || {};
    const existingSettings = await appDataStore.getSettings(defaultSettings);
    const administrator = isAdminRequest(req);
    let newSettings;

    if (administrator) {
      newSettings = requestedSettings;
      const timeoutMinutes = Number(newSettings.adminTimeoutMinutes);
      if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 1440) {
        return res.status(400).json({ error: "Platnosť administrátorského odomknutia musí byť 1 až 1440 minút." });
      }
      newSettings.adminTimeoutMinutes = normalizeAdminTimeoutMinutes(timeoutMinutes);
      const companies = await appDataStore.getCompanies();
      const validCompanyIds = new Set(companies.map((company) => String(company.id)));
      for (const [userKey, userSettings] of Object.entries(newSettings.users || {})) {
        if (!userSettings || typeof userSettings !== "object" || Array.isArray(userSettings)) {
          return res.status(400).json({ error: "Nastavenia používateľa majú neplatný formát." });
        }
        const assignedCompanyIds = normalizeCompanyIds(userSettings?.allowedCompanyIds);
        if (assignedCompanyIds.some((id) => !validCompanyIds.has(id))) {
          return res.status(400).json({ error: "Používateľovi bola priradená neexistujúca firma." });
        }
        userSettings.allowedCompanyIds = assignedCompanyIds;
        Object.assign(userSettings, normalizeDashboardPreferences(userSettings, {
          allowedCompanyIds: assignedCompanyIds,
          allowAnyCompany: req.session.user?.isAdmin === true && userKey === req.session.user.key,
        }));
      }
    } else {
      const companyId = String(requestedSettings.companyId || "").trim();
      if (!companyId || !hasCompanyAccess(req, companyId)) {
        return res.status(403).json({ error: "Nastavenia môžete meniť iba pre pridelenú firmu." });
      }
      const userKey = req.session.user?.key;
      const requestedCompanySettings = requestedSettings.perCompany?.[companyId] || {};
      newSettings = {
        ...existingSettings,
        perCompany: {
          ...(existingSettings.perCompany || {}),
          [companyId]: {
            ...(existingSettings.perCompany?.[companyId] || {}),
            ...requestedCompanySettings,
            noPeppolSend: existingSettings.perCompany?.[companyId]?.noPeppolSend === true,
          },
        },
      };
      for (const [configuredCompanyId, companySettings] of Object.entries(newSettings.perCompany)) {
        if (configuredCompanyId === companyId) continue;
        for (const passwordField of ["smtpPass", "accountantSmtpPass", "imapPass"]) {
          if (companySettings[passwordField]) companySettings[passwordField] = "********";
        }
      }

      const requestedUsers = requestedSettings.users || {};
      const currentUsers = existingSettings.users || {};
      for (const [userKey, requestedUser] of Object.entries(requestedUsers)) {
        if (Object.hasOwn(requestedUser || {}, "allowedCompanyIds")
          && JSON.stringify(normalizeCompanyIds(requestedUser.allowedCompanyIds))
          !== JSON.stringify(normalizeCompanyIds(currentUsers[userKey]?.allowedCompanyIds))) {
          return res.status(403).json({ error: "Prístup používateľov k firmám môže meniť iba Administrátor." });
        }
      }

      if (userKey && requestedUsers[userKey]) {
        const userSettings = {
          ...currentUsers[userKey],
          ...requestedUsers[userKey],
        };
        const dashboardPreferences = normalizeDashboardPreferences(userSettings, {
          allowedCompanyIds: getUserCompanyIds(req.session.user, runtimeSettings),
        });
        newSettings.users = {
          ...currentUsers,
          [userKey]: {
            ...userSettings,
            ...dashboardPreferences,
            allowedCompanyIds: currentUsers[userKey]?.allowedCompanyIds || [],
          },
        };
      }
    }

    removeLegacyMainUserSettings(newSettings);

    for (const [companyId, companySettings] of Object.entries(newSettings.perCompany || {})) {
      if (!companySettings || typeof companySettings !== "object"
        || !Object.hasOwn(companySettings, "accountingYear")) {
        continue;
      }
      try {
        companySettings.accountingYear = normalizeAccountingYear(companySettings.accountingYear);
      } catch (error) {
        return res.status(400).json({ error: `Firma ${companyId}: ${error.message}` });
      }
    }

    // OPRAVA: noPeppolSend a testMode sú teraz perCompany, netreba globálnu kontrolu
    delete newSettings.adminPassword;
    delete newSettings.fakturujApiAvailability;
    for (const companySettings of Object.values(newSettings.perCompany || {})) {
      validateImapSettings(companySettings);
    }
    // Zašifrujeme SMTP heslo, ak bolo zmenené
    if (newSettings.perCompany) {
        for (let compId in newSettings.perCompany) {
            const cSet = newSettings.perCompany[compId];
            delete cSet.generateTaxDocumentsForNonVat;
            for (const passwordField of ["smtpPass", "accountantSmtpPass", "imapPass"]) {
                if (cSet[passwordField] && cSet[passwordField] !== "********") {
                    cSet[passwordField] = encryptText(cSet[passwordField]);
                } else if (cSet[passwordField] === "********") {
                    cSet[passwordField] = existingSettings.perCompany?.[compId]?.[passwordField] || "";
                }
            }
        }
    }
    await appDataStore.saveSettings(newSettings);
    runtimeSettings = newSettings;
    res.json({ success: true });
  } catch (e) {
    res.status(e.status || (e instanceof ImapSettingsError ? e.status : 500))
      .json({ error: e.message });
  }
});

function requireExpenseCompanyId(value) {
  const companyId = value == null ? "" : String(value).trim();
  if (!companyId) throw Object.assign(new Error("Vyberte firmu."), { status: 400 });
  return companyId;
}

function requireExpenseRemoteId(value) {
  const remoteId = String(value || "").trim();
  if (!/^[a-f0-9]{24}$/i.test(remoteId)) {
    throw Object.assign(new Error("Náklad má neplatné ID."), { status: 400 });
  }
  return remoteId;
}

function receiveExpenseAttachmentUpload(req, res, next) {
  expenseAttachmentUpload.single("file")(req, res, (error) => {
    if (!error) return next();
    const status = error instanceof multer.MulterError
      ? error.code === "LIMIT_FILE_SIZE" ? 413 : 400
      : 500;
    res.status(status).json({
      error: status === 413
        ? "Súbor prekračuje limit 25 MB."
        : error.message,
    });
  });
}

async function requireExpenseAccess(req, companyId) {
  await requireExpenseCompanyAccess(req, companyId);
  const apiConfig = getApiConfig(companyId);
  if (!apiConfig) {
    throw Object.assign(new Error("Pre firmu nie je nakonfigurované API Fakturuj.si."), { status: 400 });
  }
  return apiConfig;
}

async function requireExpenseCompanyAccess(req, companyId) {
  if (!hasCompanyAccess(req, companyId)) {
    throw Object.assign(new Error("K nákladom tejto firmy nemáte prístup."), { status: 403 });
  }
  if (!(await appDataStore.getCompany(companyId))) {
    throw Object.assign(new Error("Firma sa nenašla."), { status: 404 });
  }
}

function findAccessibleExpenseSupplier(clients, req, companyId, supplierContactId) {
  const allowedCompanyIds = isAdminRequest(req)
    ? [companyId]
    : getUserCompanyIds(req.session.user, runtimeSettings);
  return clients.find((client) =>
    String(client.id) === String(supplierContactId)
    && Array.isArray(client.roles)
    && client.roles.includes("supplier")
    && canAccessClient(client, allowedCompanyIds)
    && (!Array.isArray(client.allowedCompanies)
      || client.allowedCompanies.length === 0
      || client.allowedCompanies.map(String).includes(companyId)),
  );
}

function expenseSupplierDataFromContact(contact) {
  return {
    name: contact.name || "",
    ico: contact.ico || "",
    dic: contact.dic || "",
    icDph: contact.icDph || "",
    address: contact.address || "",
    city: contact.city || "",
    postalCode: contact.zip || "",
    email: contact.email || "",
    iban: contact.iban || "",
  };
}

async function withManualExpenseLock(companyId, callback) {
  const lockName = `manual-expense:${crypto.createHash("sha256").update(String(companyId)).digest("hex").slice(0, 48)}`;
  const connection = await getPool().getConnection();
  let locked = false;
  try {
    const [rows] = await connection.execute("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (Number(rows[0]?.acquired) !== 1) {
      throw Object.assign(
        new Error("Manuálna faktúra sa nedá uložiť práve teraz. Skúste to znova."),
        { status: 503 },
      );
    }
    locked = true;
    return await callback();
  } finally {
    try {
      if (locked) await connection.execute("SELECT RELEASE_LOCK(?)", [lockName]);
    } finally {
      connection.release();
    }
  }
}

function expenseMutationLockReason(expense, { localNote = false } = {}) {
  const source = String(expense?.source || "").toUpperCase();
  const state = String(expense?.state || "").toUpperCase();
  const manual = source === "MANUAL"
    || expense?.localManualMetadata != null
    || expense?.rawData?.localManualMetadata != null;
  if (source === "PEPPOL" && !localNote) {
    return "Faktúra prijatá cez Peppol je nemenná. Upraviť možno iba internú poznámku.";
  }
  if (manual && state === "PAID") {
    return "Zaplatenú manuálne zadanú faktúru už nemožno meniť.";
  }
  return "";
}

function isManuallyEnteredExpense(expense) {
  return String(expense?.source || "").toUpperCase() === "MANUAL"
    || expense?.localManualMetadata != null
    || expense?.rawData?.localManualMetadata != null;
}

async function archiveExpenseAttachment(companyId, remoteId, upload) {
  if (!upload) throw Object.assign(new Error("Vyberte PDF, JPEG alebo PNG súbor."), { status: 400 });
  const detectedType = detectFileType(upload.buffer);
  if (!["application/pdf", "image/jpeg", "image/png"].includes(detectedType.mimeType)) {
    throw Object.assign(new Error("Podporované formáty sú PDF, JPEG a PNG."), { status: 400 });
  }
  const file = expenseArchive.archiveBuffer({ companyId, buffer: upload.buffer });
  const existing = await expenseStore.findAttachmentByHash(companyId, file.sha256);
  if (existing?.remoteId === remoteId) {
    return { status: 200, duplicate: true, attachment: existing, file };
  }
  if (existing?.sourceType === "EMAIL" && !existing.remoteId) {
    if (!(await expenseStore.linkAttachment(companyId, existing.id, remoteId))) {
      throw Object.assign(new Error("E-mailovú prílohu sa nepodarilo priradiť k nákladu."), { status: 409 });
    }
    return {
      status: 200,
      linkedExisting: true,
      attachment: (await expenseStore.listAttachmentsForExpense(companyId, remoteId))
        .find((attachment) => attachment.id === existing.id),
      file,
    };
  }
  if (existing) {
    throw Object.assign(
      new Error("Rovnaký súbor je už archivovaný pri inom náklade. Skontrolujte možné duplicitné doklady."),
      { status: 409 },
    );
  }

  const result = await expenseStore.addLocalUploadAttachment({
    companyId,
    remoteId,
    filename: safeFileName(upload.originalname || "doklad.pdf"),
    file,
  });
  return {
    status: result.created ? 201 : 200,
    duplicate: !result.created,
    attachment: (await expenseStore.listAttachmentsForExpense(companyId, remoteId))
      .find((attachment) => attachment.id === result.id),
    file,
  };
}

app.get("/api/expenses", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    if (!(await appDataStore.getCompany(companyId))) {
      return res.status(404).json({ error: "Firma sa nenašla." });
    }

    const [expenses, attachments, syncState] = await Promise.all([
      expenseStore.listRemoteExpenses(companyId),
      expenseStore.listAttachments(companyId),
      expenseStore.getSyncState(companyId),
    ]);
    const companySettings = runtimeSettings.perCompany?.[companyId] || {};
    res.json({
      expenses,
      attachments,
      integrations: {
        api: Boolean(getApiConfig(companyId)),
        imap: isImapEnabled(companySettings),
      },
      sync: {
        apiAt: syncState.last_api_sync_at || null,
        apiError: syncState.last_api_error || null,
        imapAt: syncState.last_imap_sync_at || null,
        imapError: syncState.last_imap_error || null,
      },
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/manual", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    await requireExpenseCompanyAccess(req, companyId);
    const company = await appDataStore.getCompany(companyId);
    const remoteId = req.body?.draftId
      ? requireExpenseRemoteId(req.body.draftId)
      : crypto.randomBytes(12).toString("hex");
    const clients = await appDataStore.getClients();
    const supplierContact = findAccessibleExpenseSupplier(
      clients,
      req,
      companyId,
      req.body?.supplierContactId,
    );
    if (!supplierContact) {
      return res.status(400).json({ error: "Vybraný dodávateľ nie je dostupný pre túto firmu." });
    }
    let expense;
    try {
      expense = normalizeManualExpenseInput({
        ...req.body,
        supplier: expenseSupplierDataFromContact(supplierContact),
      }, { companyId, remoteId, company });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    if (req.body.localNote != null
      && (typeof req.body.localNote !== "string" || req.body.localNote.length > 5000)) {
      return res.status(400).json({ error: "Poznámka môže mať najviac 5 000 znakov." });
    }
    const result = await withManualExpenseLock(companyId, async () => {
      const expenses = await expenseStore.listRemoteExpenses(companyId);
      const existing = await expenseStore.getRemoteExpense(companyId, remoteId);
      if (existing && !existing.localOnly) return { conflict: true };
      if (findDuplicateExpense(expenses, expense, remoteId)) return { duplicate: true };
      await expenseStore.upsertRemoteExpenses(companyId, [expense], {
        localNotes: typeof req.body.localNote === "string"
          ? { [remoteId]: req.body.localNote }
          : {},
      });
      await expenseStore.setRemoteExpenseSupplierOverride(companyId, remoteId, {
        id: supplierContact.id,
        name: supplierContact.name || "",
        ico: supplierContact.ico || "",
        dic: supplierContact.dic || "",
      });
      return {
        created: !existing,
        expense: await expenseStore.getRemoteExpense(companyId, remoteId),
      };
    });
    if (result.duplicate) {
      return res.status(409).json({
        error: "Faktúra s rovnakým číslom od tohto dodávateľa už v systéme existuje.",
      });
    }
    if (result.conflict) {
      return res.status(409).json({ error: "Toto ID už patrí synchronizovanému nákladu." });
    }
    res.status(result.created ? 201 : 200).json({ expense: result.expense });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/expenses/manual/suppliers", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    await requireExpenseCompanyAccess(req, companyId);
    const allowedCompanyIds = isAdminRequest(req)
      ? [companyId]
      : getUserCompanyIds(req.session.user, runtimeSettings);
    const clients = await appDataStore.getClients();
    const suppliers = clients
      .filter((client) => Array.isArray(client.roles)
        && client.roles.includes("supplier")
        && canAccessClient(client, allowedCompanyIds)
        && (!Array.isArray(client.allowedCompanies)
          || client.allowedCompanies.length === 0
          || client.allowedCompanies.map(String).includes(companyId)))
      .map((client) => ({
        id: String(client.id),
        name: String(client.name || ""),
        ico: String(client.ico || ""),
        dic: String(client.dic || ""),
        icDph: String(client.icDph || ""),
        address: String(client.address || ""),
        city: String(client.city || ""),
        postalCode: String(client.zip || ""),
        email: String(client.email || ""),
        iban: String(client.iban || ""),
        remoteSupplierId: String(client.fakturujIds?.[companyId]?.supplier || ""),
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "sk"));
    res.json({ suppliers });
  } catch (error) {
    res.status(error.status || error.response?.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/manual/contacts", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    await requireExpenseCompanyAccess(req, companyId);
    const source = req.body || {};
    const name = typeof source.name === "string" ? source.name.trim() : "";
    const roles = Array.isArray(source.roles)
      ? [...new Set(source.roles.filter((role) => ["client", "supplier"].includes(role)))]
      : [];
    if (!name || name.length > 255) {
      return res.status(400).json({ error: "Názov kontaktu je povinný a môže mať najviac 255 znakov." });
    }
    if (!roles.length) {
      return res.status(400).json({ error: "Vyberte aspoň jednu rolu: klient alebo dodávateľ." });
    }
    if (source.allowedCompanies != null && !Array.isArray(source.allowedCompanies)) {
      return res.status(400).json({ error: "Priradenie kontaktu k firmám nemá platný formát." });
    }
    const requestedCompanies = normalizeCompanyIds(source.allowedCompanies);
    const accessibleCompanies = isAdminRequest(req)
      ? (await appDataStore.getCompanies()).map((company) => String(company.id))
      : getUserCompanyIds(req.session.user, runtimeSettings);
    if (requestedCompanies.some((id) => !accessibleCompanies.includes(id))) {
      return res.status(403).json({ error: "Kontakt možno priradiť iba k firmám, ku ktorým máte prístup." });
    }
    const fields = {
      ico: 32, dic: 32, icDph: 32, address: 512, city: 255, zip: 32,
      country: 100, email: 320, phone: 64, iban: 42, swift: 32,
      defaultNote: 5000, internalNote: 5000, finalName: 255, finalAddress: 512,
      finalCity: 255, finalZip: 32,
    };
    const contact = {
      id: crypto.randomBytes(12).toString("hex"),
      name,
      roles,
      allowedCompanies: requestedCompanies.length
        ? requestedCompanies
        : isAdminRequest(req) ? [] : [companyId],
      country: "Slovensko",
    };
    for (const [field, maxLength] of Object.entries(fields)) {
      const value = source[field] == null ? "" : source[field];
      if (typeof value !== "string" || value.length > maxLength) {
        return res.status(400).json({ error: `Pole kontaktu ${field} má neplatnú hodnotu.` });
      }
      if (value) contact[field] = value.trim();
    }
    await appDataStore.saveClient(contact);
    res.status(201).json({ success: true, client: contact });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/manual/send", receiveExpenseAttachmentUpload, async (req, res) => {
  let companyId = "";
  let draftId = "";
  let remoteId = "";
  let createdThisRequest = false;
  let outcomeUnknown = false;
  try {
    let body;
    try {
      body = JSON.parse(req.body?.payload || "");
    } catch {
      return res.status(400).json({ error: "Údaje faktúry nemajú platný formát." });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ error: "Údaje faktúry nemajú platný formát." });
    }
    companyId = requireExpenseCompanyId(body.companyId);
    const apiConfig = await requireExpenseAccess(req, companyId);
    const company = await appDataStore.getCompany(companyId);
    draftId = requireExpenseRemoteId(body.draftId);
    if (typeof body.supplierContactId !== "string" || !body.supplierContactId.trim()) {
      return res.status(400).json({ error: "Vyberte dodávateľa z kontaktov." });
    }
    if (body.localNote != null
      && (typeof body.localNote !== "string" || body.localNote.length > 5000)) {
      return res.status(400).json({ error: "Poznámka môže mať najviac 5 000 znakov." });
    }

    const clients = await appDataStore.getClients();
    const supplierContact = findAccessibleExpenseSupplier(clients, req, companyId, body.supplierContactId);
    if (!supplierContact) {
      return res.status(400).json({ error: "Vybraný dodávateľ nie je dostupný pre túto firmu." });
    }
    const supplierData = expenseSupplierDataFromContact(supplierContact);
    let expense;
    try {
      expense = normalizeManualExpenseInput(
        { ...body, supplier: supplierData },
        { companyId, remoteId: draftId, company },
      );
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const detectedReceiptType = req.file ? detectFileType(req.file.buffer) : null;
    if (detectedReceiptType
      && !["application/pdf", "image/jpeg", "image/png"].includes(detectedReceiptType.mimeType)) {
      return res.status(400).json({ error: "Podporované formáty sú PDF, JPEG a PNG." });
    }
    const initialSubmission = await expenseStore.getManualExpenseSubmission(companyId, draftId);
    if (!initialSubmission || initialSubmission.status === "FAILED") {
      const localExpenses = await expenseStore.listRemoteExpenses(companyId);
        if (findDuplicateExpense(localExpenses, expense, draftId)) {
        return res.status(409).json({
          error: "Faktúra s rovnakým číslom od tohto dodávateľa už v systéme existuje.",
        });
      }
    }
    const result = await withManualExpenseLock(companyId, async () => {
      let submission = await expenseStore.getManualExpenseSubmission(companyId, draftId);
      if (submission?.status === "PENDING") {
        outcomeUnknown = true;
        throw Object.assign(
          new Error("Výsledok predchádzajúceho odoslania nie je potvrdený. Overte náklad vo Fakturuj.si pred ďalším pokusom."),
          { status: 409 },
        );
      }
      const { contact: linkedSupplierContact, supplier } = await ensureFakturujSupplierContact({
        apiConfig,
        companyId,
        contact: supplierContact,
        getClients: () => appDataStore.getClients(),
        saveClient: (client) => appDataStore.saveClient(client),
      });
      const remotePayload = buildFakturujExpensePayload(expense.rawData, {
        fakturujCompanyId: apiConfig.fakturujCompanyId,
        supplierId: supplier.id,
      });
      const requestHash = crypto.createHash("sha256")
        .update(JSON.stringify({
          payload: remotePayload,
          paymentMethod: expense.rawData.paymentMethod || "",
          paidAt: expense.paidAt,
        }))
        .digest("hex");
      if (submission?.status === "PENDING") {
        outcomeUnknown = true;
        if (submission.requestHash !== requestHash) {
          throw Object.assign(
            new Error("Údaje rozpracovanej faktúry sa po nejednoznačnom odoslaní zmenili. Overte pôvodný náklad vo Fakturuj.si."),
            { status: 409, outcomeUnknown: true },
          );
        }
        const remoteExpenses = await fetchAllExpenses({ apiConfig, companyId });
        await expenseStore.upsertRemoteExpenses(companyId, remoteExpenses);
        const matchingExpenses = remoteExpenses.filter((candidate) =>
          String(candidate.rawData?.supplierId || candidate.rawData?.supplier?._id || "")
            === String(supplier.id)
          && String(candidate.supplierInvoiceNumber || "").trim().toUpperCase()
            === expense.supplierInvoiceNumber.trim().toUpperCase()
          && String(candidate.name || "") === expense.name
          && Number(candidate.price) === Number(expense.price)
          && String(candidate.currency || "").toUpperCase() === expense.currency,
        );
        if (matchingExpenses.length !== 1) {
          throw Object.assign(
            new Error("Výsledok predchádzajúceho odoslania ešte nemožno potvrdiť. Skontrolujte náklad vo Fakturuj.si a skúste overenie neskôr."),
            { status: 409, outcomeUnknown: true },
          );
        }
        remoteId = matchingExpenses[0].remoteId;
        await expenseStore.updateManualExpenseSubmission(companyId, draftId, {
          status: "CREATED",
          requestHash,
          remoteId,
          lastError: null,
        });
        submission = { ...submission, status: "CREATED", requestHash, remoteId };
        outcomeUnknown = false;
      }
      if (submission?.status === "CREATED") {
        if (submission.requestHash !== requestHash) {
          throw Object.assign(
            new Error("Táto rozpracovaná faktúra už bola vytvorená. Upravte ju v detaile nákladu, aby nevznikla duplicita."),
            { status: 409 },
          );
        }
        remoteId = submission.remoteId;
      } else {
        if (req.file) {
          const receiptHash = crypto.createHash("sha256").update(req.file.buffer).digest("hex");
          const existingReceipt = await expenseStore.findAttachmentByHash(companyId, receiptHash);
          if (existingReceipt
            && existingReceipt.remoteId !== draftId
            && !(existingReceipt.sourceType === "EMAIL" && !existingReceipt.remoteId)) {
            throw Object.assign(
              new Error("Rovnaký súbor je už archivovaný pri inom náklade. Skontrolujte možné duplicitné doklady."),
              { status: 409 },
            );
          }
        }
        const remoteExpenses = await fetchAllExpenses({ apiConfig, companyId });
        await expenseStore.upsertRemoteExpenses(companyId, remoteExpenses);
        const candidate = {
          ...expense,
          rawData: { ...expense.rawData, supplierId: supplier.id },
        };
        const existingExpenses = await expenseStore.listRemoteExpenses(companyId);
        if (findDuplicateExpense([...remoteExpenses, ...existingExpenses], candidate, draftId)) {
          throw Object.assign(
            new Error("Faktúra s rovnakým číslom od tohto dodávateľa už vo Fakturuj.si alebo v systéme existuje."),
            { status: 409 },
          );
        }
        if (!submission) {
          await expenseStore.createManualExpenseSubmission(companyId, draftId, requestHash);
        } else {
          await expenseStore.updateManualExpenseSubmission(companyId, draftId, {
            status: "PENDING",
            requestHash,
            lastError: null,
          });
        }
        try {
          const created = await createFakturujExpense({
            apiConfig,
            payload: remotePayload,
          });
          remoteId = created.id;
          createdThisRequest = true;
          await expenseStore.updateManualExpenseSubmission(companyId, draftId, {
            status: "CREATED",
            requestHash,
            remoteId,
            lastError: null,
          });
        } catch (error) {
          outcomeUnknown = Boolean(error.remoteOutcomeUnknown);
          if (!error.remoteOutcomeUnknown && (error.status || 500) < 500) {
            await expenseStore.updateManualExpenseSubmission(companyId, draftId, {
              status: "FAILED",
              requestHash,
              lastError: error.message,
            });
          }
          throw error;
        }
      }

      if (expense.rawData.paymentMethod) {
        await patchFakturujExpense({
          apiConfig,
          expenseId: remoteId,
          changes: { paymentMethod: expense.rawData.paymentMethod },
        });
      }
      if (expense.state === "PAID") {
        await patchExpenseState({
          apiConfig,
          expenseId: remoteId,
          state: "PAID",
          paidAt: expense.paidAt,
        });
      }
      const remoteDetail = await fetchExpenseDetail({ apiConfig, expenseId: remoteId });
      const syncedAt = new Date().toISOString();
      const normalized = normalizeExpense(remoteDetail, companyId, syncedAt);
      const localMetadata = {
        ...(expense.rawData.category ? { category: expense.rawData.category } : {}),
        ...(expense.rawData.costCenter ? { costCenter: expense.rawData.costCenter } : {}),
      };
      const storedExpense = {
        ...normalized,
        source: "MANUAL",
        rawData: {
          ...normalized.rawData,
          ...localMetadata,
          localManualMetadata: localMetadata,
        },
      };
      await expenseStore.upsertRemoteExpenses(companyId, [storedExpense], {
        localNotes: { [remoteId]: body.localNote || "" },
        replaceLocalIds: { [remoteId]: draftId },
      });
      await expenseStore.setRemoteExpenseSupplierOverride(companyId, remoteId, {
        id: supplier.id,
        name: linkedSupplierContact.name || supplier.name,
        ico: linkedSupplierContact.ico || supplier.ico,
        dic: linkedSupplierContact.dic || supplier.dic,
      });
      await expenseStore.setLocalExpenseNote(companyId, remoteId, body.localNote || "");

      const currentSubmission = await expenseStore.getManualExpenseSubmission(companyId, draftId);
      if (req.file) {
        const archivedFile = expenseArchive.archiveBuffer({
          companyId,
          buffer: req.file.buffer,
        });
        if (currentSubmission.receiptHash && currentSubmission.receiptHash !== archivedFile.sha256) {
          throw Object.assign(
            new Error("Pre túto rozpracovanú faktúru už bol zvolený iný súbor. Pokračujte s pôvodnou prílohou."),
            { status: 409 },
          );
        }
        await archiveExpenseAttachment(companyId, remoteId, req.file);
        if (!await expenseStore.recordManualExpenseReceipt(
          companyId,
          draftId,
          archivedFile.sha256,
        )) {
          throw Object.assign(new Error("Prílohu sa nepodarilo priradiť k odoslaniu faktúry."), { status: 409 });
        }
        if (!currentSubmission.receiptUploaded) {
          await attachExpenseReceipt({
            apiConfig,
            expenseId: remoteId,
            buffer: req.file.buffer,
            filename: safeFileName(req.file.originalname || "doklad.pdf"),
            contentType: detectedReceiptType.mimeType,
          });
          await expenseStore.recordManualExpenseReceipt(
            companyId,
            draftId,
            archivedFile.sha256,
            true,
          );
        }
      } else if (currentSubmission.receiptHash && !currentSubmission.receiptUploaded) {
        throw Object.assign(
          new Error("Predchádzajúce nahratie prílohy nie je potvrdené. Vyberte znovu ten istý súbor."),
          { status: 409 },
        );
      }
      return {
        expense: await expenseStore.getRemoteExpense(companyId, remoteId),
        attachments: await expenseStore.listAttachmentsForExpense(companyId, remoteId),
      };
    });
    res.status(createdThisRequest ? 201 : 200).json({ success: true, remoteId, ...result });
  } catch (error) {
    const status = error.status || error.response?.status || 500;
    outcomeUnknown ||= Boolean(error.remoteOutcomeUnknown || error.outcomeUnknown);
    res.status(status).json({
      error: error.message,
      outcomeUnknown,
      ...(remoteId ? { remoteId } : {}),
    });
  }
});

app.get("/api/expenses/suppliers", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    const apiConfig = await requireExpenseAccess(req, companyId);
    const suppliers = await fetchExpenseSuppliers({ apiConfig });
    res.json({ suppliers });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/expenses/:remoteId", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    if (!(await appDataStore.getCompany(companyId))) {
      return res.status(404).json({ error: "Firma sa nenašla." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense) return res.status(404).json({ error: "Náklad sa nenašiel." });
    if (cachedExpense.localOnly) {
      return res.json({ expense: cachedExpense, cached: false });
    }
    if (cachedExpense.remoteDeletedAt) {
      return res.json({ expense: cachedExpense, cached: true });
    }
    const apiConfig = await requireExpenseAccess(req, companyId);
    const expense = await fetchExpenseDetail({ apiConfig, expenseId: remoteId });
    await expenseStore.upsertRemoteExpenses(companyId, [
      normalizeExpense(expense, companyId, new Date().toISOString()),
    ]);
    res.json({
      expense: {
        ...expense,
        companyId,
        remoteId,
        localSupplierOverride: cachedExpense.localSupplierOverride,
        localNote: cachedExpense.localNote,
      },
      cached: false,
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/expenses/:remoteId/local-note", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    if (typeof req.body?.note !== "string" || req.body.note.length > 5000) {
      return res.status(400).json({ error: "Poznámka musí byť text s dĺžkou najviac 5 000 znakov." });
    }
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense) return res.status(404).json({ error: "Náklad sa nenašiel." });
    const saveNote = async () => {
      const current = await expenseStore.getRemoteExpense(companyId, remoteId);
      if (!current) throw Object.assign(new Error("Náklad sa nenašiel."), { status: 404 });
      const lockReason = expenseMutationLockReason(current, { localNote: true });
      if (lockReason) throw Object.assign(new Error(lockReason), { status: 409 });
      await expenseStore.setLocalExpenseNote(companyId, remoteId, req.body.note);
    };
    if (isManuallyEnteredExpense(cachedExpense)) {
      await withManualExpenseLock(companyId, saveNote);
    } else {
      await saveNote();
    }
    res.json({ success: true, localNote: req.body.note });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/expenses/:remoteId/state", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    if (!(await appDataStore.getCompany(companyId))) {
      return res.status(404).json({ error: "Firma sa nenašla." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense) return res.status(404).json({ error: "Náklad sa nenašiel." });
    const state = req.body?.state;
    if (!["NOT_PAID", "PARTIALLY_PAID", "PAID"].includes(state)) {
      return res.status(400).json({ error: "Stav musí byť NOT_PAID, PARTIALLY_PAID alebo PAID." });
    }
    if (req.body.paidAt != null
      && (!Number.isSafeInteger(req.body.paidAt) || req.body.paidAt < 0)) {
      return res.status(400).json({ error: "Dátum úhrady nemá platný formát." });
    }
    const paidAt = state === "PAID" ? req.body.paidAt ?? Date.now() : null;
    const updateState = async () => {
      const current = await expenseStore.getRemoteExpense(companyId, remoteId);
      if (!current) throw Object.assign(new Error("Náklad sa nenašiel."), { status: 404 });
      if (current.remoteDeletedAt) {
        throw Object.assign(new Error("Náklad už bol odstránený z Fakturuj.si."), { status: 409 });
      }
      const lockReason = expenseMutationLockReason(current);
      if (lockReason) throw Object.assign(new Error(lockReason), { status: 409 });
      if (current.localOnly) {
        await expenseStore.updateRemoteExpenseState(companyId, remoteId, state, paidAt);
        return { ...current, state, paidAt };
      }
      const apiConfig = await requireExpenseAccess(req, companyId);
      const result = await patchExpenseState({
        apiConfig,
        expenseId: remoteId,
        state,
        paidAt,
      });

      try {
        await expenseStore.updateRemoteExpenseState(companyId, remoteId, result.state, paidAt);
      } catch (error) {
        console.error(`Stav nákladu ${remoteId} sa zmenil vo Fakturuj.si, ale lokálna kópia sa neaktualizovala: ${error.message}`);
        throw Object.assign(
          new Error("Stav sa zmenil vo Fakturuj.si, ale lokálnu kópiu sa nepodarilo aktualizovať. Spustite synchronizáciu."),
          { status: 500 },
        );
      }
      return { ...current, state: result.state, paidAt };
    };
    const expense = isManuallyEnteredExpense(cachedExpense)
      ? await withManualExpenseLock(companyId, updateState)
      : await updateState();
    res.json({ expense });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/expenses/:remoteId/manual", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const company = await appDataStore.getCompany(companyId);
    if (!company) return res.status(404).json({ error: "Firma sa nenašla." });
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense || !cachedExpense.localOnly) {
      return res.status(404).json({ error: "Manuálne zadaná faktúra sa nenašla." });
    }
    let supplierContact = null;
    if (typeof req.body.supplierContactId === "string" && req.body.supplierContactId.trim()) {
      supplierContact = findAccessibleExpenseSupplier(
        await appDataStore.getClients(),
        req,
        companyId,
        req.body.supplierContactId,
      );
      if (!supplierContact) {
        return res.status(400).json({ error: "Vybraný dodávateľ nie je dostupný pre túto firmu." });
      }
    }
    let expense;
    try {
      expense = normalizeManualExpenseInput({
        ...req.body,
        ...(supplierContact ? { supplier: expenseSupplierDataFromContact(supplierContact) } : {}),
      }, { companyId, remoteId, company });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    if (req.body.localNote != null
      && (typeof req.body.localNote !== "string" || req.body.localNote.length > 5000)) {
      return res.status(400).json({ error: "Poznámka môže mať najviac 5 000 znakov." });
    }
    const result = await withManualExpenseLock(companyId, async () => {
      const current = await expenseStore.getRemoteExpense(companyId, remoteId);
      if (!current || !current.localOnly) {
        throw Object.assign(new Error("Manuálne zadaná faktúra sa nenašla."), { status: 404 });
      }
      const lockReason = expenseMutationLockReason(current);
      if (lockReason) throw Object.assign(new Error(lockReason), { status: 409 });
      const expenses = await expenseStore.listRemoteExpenses(companyId);
      if (findDuplicateExpense(expenses, expense, remoteId)) return { duplicate: true };
      await expenseStore.upsertRemoteExpenses(companyId, [expense], {
        localNotes: typeof req.body.localNote === "string"
          ? { [remoteId]: req.body.localNote }
          : {},
      });
      if (supplierContact) {
        await expenseStore.setRemoteExpenseSupplierOverride(companyId, remoteId, {
          id: supplierContact.id,
          name: supplierContact.name || "",
          ico: supplierContact.ico || "",
          dic: supplierContact.dic || "",
        });
      }
      return { expense: await expenseStore.getRemoteExpense(companyId, remoteId) };
    });
    if (result.duplicate) {
      return res.status(409).json({
        error: "Faktúra s rovnakým číslom od tohto dodávateľa už v systéme existuje.",
      });
    }
    res.json({ expense: result.expense });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.patch("/api/expenses/:remoteId", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    const apiConfig = await requireExpenseAccess(req, companyId);
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense) return res.status(404).json({ error: "Náklad sa nenašiel." });
    const lockReason = expenseMutationLockReason(cachedExpense);
    if (lockReason) return res.status(409).json({ error: lockReason });
    if (cachedExpense.remoteDeletedAt) {
      return res.status(409).json({ error: "Náklad už bol odstránený z Fakturuj.si." });
    }

    const changes = req.body?.changes;
    let supplierOverride = cachedExpense.localSupplierOverride;
    let changedSupplier = false;
    if (changes && typeof changes === "object" && !Array.isArray(changes)
      && Object.prototype.hasOwnProperty.call(changes, "supplierId")) {
      changedSupplier = true;
      if (changes.supplierId == null) {
        supplierOverride = null;
      } else {
        const suppliers = await fetchExpenseSuppliers({ apiConfig });
        supplierOverride = suppliers.find((supplier) => supplier.id === String(changes.supplierId));
        if (!supplierOverride) {
          return res.status(400).json({ error: "Vybraný dodávateľ nepatrí k tejto firme alebo sa nenašiel." });
        }
      }
    }
    const applyChanges = async () => {
      const current = await expenseStore.getRemoteExpense(companyId, remoteId);
      if (!current) throw Object.assign(new Error("Náklad sa nenašiel."), { status: 404 });
      const currentLockReason = expenseMutationLockReason(current);
      if (currentLockReason) throw Object.assign(new Error(currentLockReason), { status: 409 });
      if (current.remoteDeletedAt) {
        throw Object.assign(new Error("Náklad už bol odstránený z Fakturuj.si."), { status: 409 });
      }
      const expense = await patchFakturujExpense({
        apiConfig,
        expenseId: remoteId,
        changes,
      });
      try {
        await expenseStore.upsertRemoteExpenses(companyId, [
          normalizeExpense(expense, companyId, new Date().toISOString()),
        ]);
        if (changedSupplier) {
          if (supplierOverride) {
            await expenseStore.setRemoteExpenseSupplierOverride(companyId, remoteId, supplierOverride);
          } else {
            await expenseStore.clearRemoteExpenseSupplierOverride(companyId, remoteId);
          }
        }
      } catch (error) {
        console.error(`Náklad ${remoteId} sa upravil vo Fakturuj.si, ale lokálna kópia sa neaktualizovala: ${error.message}`);
        throw Object.assign(
          new Error("Náklad sa upravil vo Fakturuj.si, ale lokálnu kópiu sa nepodarilo aktualizovať. Spustite synchronizáciu."),
          { status: 500 },
        );
      }
      return {
        ...expense,
        companyId,
        remoteId,
        localSupplierOverride: supplierOverride,
      };
    };
    const expense = isManuallyEnteredExpense(cachedExpense)
      ? await withManualExpenseLock(companyId, applyChanges)
      : await applyChanges();
    res.json({ expense });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/:remoteId/attachments", receiveExpenseAttachmentUpload, async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    if (!(await expenseStore.getRemoteExpense(companyId, remoteId))) {
      return res.status(404).json({ error: "Náklad sa nenašiel." });
    }
    const { status, file, ...result } = await archiveExpenseAttachment(companyId, remoteId, req.file);
    res.status(status).json({ success: true, ...result });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/expenses/:remoteId/peppol/preview", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    if (!(await expenseStore.getRemoteExpense(companyId, remoteId))) {
      return res.status(404).json({ error: "Náklad sa nenašiel." });
    }
    const attachments = await expenseStore.listExpenseArchiveEntries(companyId, remoteId);
    const xmlAttachment = attachments.find((attachment) => attachment.sourceType === "PEPPOL_XML");
    if (!xmlAttachment) {
      return res.status(404).json({ error: "K nákladu nie je lokálne archivované Peppol XML." });
    }
    const filePath = expenseArchive.resolveArchivePath(xmlAttachment.relativePath);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Archivovaný Peppol XML súbor sa nenašiel." });
    }
    let preview;
    try {
      preview = parseExpenseUbl(fs.readFileSync(filePath, "utf8"));
    } catch (error) {
      return res.status(422).json({ error: error.message });
    }
    res.json({ preview });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/expenses/:remoteId/attachments.zip", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.query.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    if (!(await expenseStore.getRemoteExpense(companyId, remoteId))) {
      return res.status(404).json({ error: "Náklad sa nenašiel." });
    }
    const attachments = await expenseStore.listExpenseArchiveEntries(companyId, remoteId);
    if (attachments.length === 0) {
      return res.status(404).json({ error: "K nákladu nie sú archivované žiadne prílohy." });
    }
    const archiveEntries = attachments.map((attachment, index) => {
      const filePath = expenseArchive.resolveArchivePath(attachment.relativePath);
      if (!fs.existsSync(filePath)) {
        throw Object.assign(new Error(`Archivovaný súbor ${attachment.filename} sa nenašiel.`), { status: 404 });
      }
      return {
        filePath,
        archiveName: `${String(index + 1).padStart(2, "0")}-${safeFileName(attachment.filename)}`,
      };
    });

    const zipFile = new yazl.ZipFile();
    archiveEntries.forEach(({ filePath, archiveName }) => zipFile.addFile(filePath, archiveName));
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="expense-${remoteId}-attachments.zip"`);
    const responsePipeline = pipeline(zipFile.outputStream, res);
    zipFile.end();
    await responsePipeline;
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.delete("/api/expenses/:remoteId", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = requireExpenseRemoteId(req.params.remoteId);
    const cachedExpense = await expenseStore.getRemoteExpense(companyId, remoteId);
    if (!cachedExpense) return res.status(404).json({ error: "Náklad sa nenašiel." });
    res.status(409).json({ error: "Prijaté náklady nie je možné zmazať." });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/sync", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const result = await syncCompanyExpenses(companyId);
    if (result.skipped) return res.status(400).json({ error: result.reason });
    res.status(result.success ? 200 : 502).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/expenses/auto-sync", async (req, res) => {
  try {
    const companies = (await appDataStore.getCompanies())
      .filter((company) => hasCompanyAccess(req, company.id));
    const results = [];
    for (const company of companies) {
      const companyId = String(company.id);
      if (!getApiConfig(companyId)
        && !isImapEnabled(runtimeSettings.perCompany?.[companyId] || {})) continue;
      results.push(await syncCompanyExpenses(companyId, { automatic: true }));
    }
    const success = results.every((result) => result.skipped || result.success);
    res.status(success ? 200 : 502).json({ success, results });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/expenses/imap-test", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nastaveniam tejto firmy nemáte prístup." });
    }
    const settings = runtimeSettings.perCompany?.[companyId] || {};
    await verifyImapConnection({
      settings,
      decryptPassword: (value) => decryptText(value),
    });
    res.json({ success: true, message: "IMAP pripojenie je funkčné." });
  } catch (error) {
    res.status(error instanceof ImapSettingsError ? error.status : 502)
      .json({ error: error.message });
  }
});

app.post("/api/expenses/attachments/:id/link", async (req, res) => {
  try {
    const companyId = requireExpenseCompanyId(req.body?.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K nákladom tejto firmy nemáte prístup." });
    }
    const remoteId = String(req.body?.remoteId || "");
    if (!/^[a-f0-9]{24}$/i.test(remoteId)) {
      return res.status(400).json({ error: "Vybraný náklad má neplatné ID." });
    }
    const attachment = await expenseStore.getAttachment(companyId, req.params.id);
    if (!attachment || attachment.sourceType !== "EMAIL") {
      return res.status(404).json({ error: "Emailová príloha sa nenašla." });
    }
    const linked = await expenseStore.linkAttachment(companyId, req.params.id, remoteId);
    if (!linked) return res.status(404).json({ error: "Náklad sa nenašiel alebo príloha nie je emailová." });
    res.json({ success: true });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/api/expenses/attachments/:id/content", async (req, res) => {
  try {
    const attachment = await expenseStore.getAttachmentById(req.params.id);
    if (!attachment) return res.status(404).json({ error: "Príloha sa nenašla." });
    if (!hasCompanyAccess(req, attachment.companyId)) {
      return res.status(403).json({ error: "K tejto prílohe nemáte prístup." });
    }

    const filePath = expenseArchive.resolveArchivePath(attachment.relativePath);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Súbor prílohy sa na disku nenašiel." });
    }
    const stat = fs.statSync(filePath);
    const safeName = safeFileName(attachment.filename);
    const fallbackName = safeName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    const disposition = req.query.download === "1"
      || ["application/zip", "application/xml"].includes(attachment.contentType)
      ? "attachment"
      : "inline";
    res.setHeader("Content-Type", attachment.contentType);
    res.setHeader("Content-Length", stat.size);
    res.setHeader("Content-Disposition",
      `${disposition}; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    const stream = fs.createReadStream(filePath);
    stream.on("error", (error) => {
      console.error(`Čítanie prílohy ${attachment.id} zlyhalo: ${error.message}`);
      if (res.headersSent) res.destroy(error);
      else res.status(500).json({ error: "Prílohu sa nepodarilo načítať." });
    });
    stream.pipe(res);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// --- SKLAD ---
function requireCompanyId(value) {
  const companyId = value == null ? "" : String(value).trim();
  if (!companyId) {
    const error = new Error("Vyberte firmu pre prácu s cenníkom.");
    error.statusCode = 400;
    throw error;
  }

  return companyId;
}

app.get("/api/items", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.query.companyId);
    const company = await appDataStore.getCompany(companyId);
    if (!company) return res.status(404).json({ error: "Vybraná firma neexistuje." });
    let items = await appDataStore.getCatalogItems(companyId);
    let changed = false;
    
    // Zistíme, či každá položka má unikátne _id (potrebné pre editáciu)
    items = items.map((item, i) => {
       if (!item._id) { 
           item._id = Date.now().toString() + i; 
           changed = true; 
       }
       return item;
    });
    
    if (changed) await appDataStore.replaceCatalogItems(companyId, items);
    res.json(items);
  } catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
});
app.post("/api/items", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.query.companyId);
    let items = await appDataStore.getCatalogItems(companyId);
    if (!(await appDataStore.getCompany(companyId))) {
      return res.status(404).json({ error: "Vybraná firma neexistuje." });
    }
    const newItem = req.body;
    const code = String(newItem["Kód"] || "").trim();

    // KONTROLA DUPLICITY
    if (code && items.some(i => String(i["Kód"] || "").trim() === code)) {
        return res.status(400).json({ error: "Položka s týmto kódom už existuje!" });
    }

    newItem._id = Date.now().toString();
    newItem.localChanged = true; 
    items.push(newItem);
    await appDataStore.replaceCatalogItems(companyId, items);
    res.json({ success: true, item: newItem });
  } catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
});

app.put("/api/items/:id", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.query.companyId);
    let items = await appDataStore.getCatalogItems(companyId);
    const index = items.findIndex(i => String(i._id) === String(req.params.id));
    
    if (index !== -1) {
      const code = String(req.body["Kód"] || "").trim();
      
      // KONTROLA DUPLICITY (okrem seba samého)
      if (code && items.some((i, idx) => idx !== index && String(i["Kód"] || "").trim() === code)) {
          return res.status(400).json({ error: "Iná položka s týmto kódom už existuje!" });
      }

      items[index] = { ...items[index], ...req.body, localChanged: true };
      await appDataStore.replaceCatalogItems(companyId, items);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Položka sa nenašla." });
    }
  } catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
});

app.delete("/api/items/:id", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.query.companyId);
    let items = await appDataStore.getCatalogItems(companyId);
    items = items.filter(i => String(i._id) !== String(req.params.id));
    await appDataStore.replaceCatalogItems(companyId, items);
    res.json({ success: true });
  } catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
});

app.get("/api/items/download", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.query.companyId);
    const items = await appDataStore.getCatalogItems(companyId);
    
    // Vytvoríme Excel hárky z JSON dát
    const ws = xlsx.utils.json_to_sheet(items);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Sklad");
    
    // Vygenerujeme binárny buffer
    const buf = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    
    // Odošleme ako súbor na stiahnutie
    const requestedFileName = path.basename(String(req.query.fileName || "sablona-sklad.xlsx"));
    const safeFileName = requestedFileName.replace(/[\\/"\r\n]/g, "-");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName}"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buf);
  } catch (error) { 
    res.status(error.statusCode || 500).send("Chyba pri exporte do Excelu: " + error.message);
  }
});

app.post("/api/items/upload", upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Nebol nahratý žiadny súbor." });
    const companyId = requireCompanyId(req.body.companyId);
    if (!hasCompanyAccess(req, companyId)) {
      return res.status(403).json({ error: "K tejto firme nemáte pridelený prístup." });
    }
    if (!(await appDataStore.getCompany(companyId))) {
      return res.status(404).json({ error: "Vybraná firma neexistuje." });
    }
    
    // Načítame Excel priamo z pamäte (buffer)
    const workbook = xlsx.read(req.file.buffer, { type: "buffer" });
    const rawItems = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    
    // Prevedieme do čistého JSON formátu (takého, aký používa aplikácia)
    const cleanItems = rawItems.map(item => {
      const clean = {};
      for (let key in item) {
        if (item.hasOwnProperty(key)) clean[key.trim()] = item[key];
      }
      return {
        "Kód": clean["Kód"] || "",
        "Názov *": clean["Názov *"] || clean["Názov"] || "",
        "Merná jednotka": clean["Merná jednotka"] || "ks",
        "Cena bez DPH *": clean["Cena bez DPH *"] || 0,
        "DPH %": clean["DPH %"] || 0
      };
    });

    await appDataStore.replaceCatalogItems(companyId, cleanItems);
    
    res.json({ success: true, message: `Súbor bol úspešne naimportovaný. V systéme je teraz ${cleanItems.length} položiek.` });
  } catch (error) { 
    res.status(error.statusCode || 500).json({ error: "Chyba pri nahrávaní súboru: " + error.message });
  }
});

// --- KLIENTI A FIRMY ---
const clientsPath = path.join(dataDir, "clients.json");
const companiesPath = path.join(dataDir, "companies.json");

app.get("/api/clients", async (req, res) => {
  try {
    const clients = await appDataStore.getClients();
    const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
    res.json(isAdminRequest(req)
      ? clients
      : clients
        .filter((client) => canAccessClient(client, allowedCompanyIds))
        .map((client) => ({
          ...client,
          allowedCompanies: normalizeCompanyIds(client.allowedCompanies)
            .filter((companyId) => allowedCompanyIds.includes(companyId)),
          fakturujIds: client.fakturujIds
            && Object.values(client.fakturujIds).some((value) => value && typeof value === "object")
            ? Object.fromEntries(
              Object.entries(client.fakturujIds)
                .filter(([companyId]) => allowedCompanyIds.includes(String(companyId))),
            )
            : client.fakturujIds,
        })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.post("/api/clients", async (req, res) => {
  req.body.id = Date.now().toString();
  await appDataStore.saveClient(req.body);
  res.json({ success: true, client: req.body });
});
app.put("/api/clients/:id", async (req, res) => {
  const clients = await appDataStore.getClients();
  const client = clients.find(c => String(c.id) === String(req.params.id));
  if (client) {
    await appDataStore.saveClient({ ...client, ...req.body, id: String(req.params.id) });
    res.json({ success: true });
  } else res.status(404).json({ error: "Nenájdené" });
});
app.delete("/api/clients/:id", async (req, res) => {
  try {
    await appDataStore.deleteClient(req.params.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/companies", async (req, res) => {
  try {
    const companies = await appDataStore.getCompanies();
    res.json(filterCompaniesForUser(
      companies,
      req.session.user,
      runtimeSettings,
      isAdminRequest(req),
    ));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.post("/api/companies", async (req, res) => {
  if (!isAdminRequest(req)) {
    return res.status(403).json({ error: "Novú firmu môže vytvoriť iba Administrátor." });
  }
  const company = { ...req.body, id: Date.now().toString() };
  const validation = normalizeCompanyVatSettings(company);
  if (validation.error) return res.status(400).json({ error: validation.error });
  await appDataStore.saveCompany(validation.company);
  res.json({ success: true, company: validation.company });
});
app.put("/api/companies/:id", async (req, res) => {
  const company = await appDataStore.getCompany(req.params.id);
  if (company) {
    const updatedCompany = { ...company, ...req.body, id: String(req.params.id) };
    const validation = normalizeCompanyVatSettings(updatedCompany);
    if (validation.error) return res.status(400).json({ error: validation.error });
    await appDataStore.saveCompany(validation.company);
    res.json({ success: true });
  } else res.status(404).json({ error: "Nenájdené" });
});

app.get("/api/documents/years", async (req, res) => {
  try {
    const baseDocsDir = path.join(dataDir, "documents");
    let years = new Set([new Date().getFullYear().toString()]);
    for (const companySettings of Object.values(runtimeSettings.perCompany || {})) {
      const accountingYear = String(companySettings?.accountingYear || "");
      if (/^\d{4}$/.test(accountingYear)
        && Number(accountingYear) >= 1900 && Number(accountingYear) <= 9999) {
        years.add(accountingYear);
      }
    }
    if (fs.existsSync(baseDocsDir)) {
      fs.readdirSync(baseDocsDir).forEach((entry) => {
        if (fs.statSync(path.join(baseDocsDir, entry)).isDirectory() && /^\d{4}$/.test(entry)) {
          years.add(entry);
        }
      });
    }
    (await documentStore.listYears()).forEach((year) => years.add(String(year)));
    res.json(Array.from(years).sort((a, b) => b - a));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

async function getMaximumDocumentSequences(companyId, numberings) {
  const maxNumbers = numberings.map(() => 0);
  const considerNumber = (value) => {
    numberings.forEach((numbering, index) => {
      const sequence = numbering.extract(value);
      if (sequence !== null) maxNumbers[index] = Math.max(maxNumbers[index], sequence);
    });
  };

  const documentsDir = path.join(dataDir, "documents");
  const directories = fs.existsSync(documentsDir)
    ? [
        documentsDir,
        ...fs.readdirSync(documentsDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(documentsDir, entry.name)),
      ]
    : [];
  for (const directory of directories) {
    const files = fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === ".xml");
    for (const file of files) {
      const filePath = path.join(directory, file.name);
      let document;
      try {
        document = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
      } catch {
        throw new Error(`Číslovanie nemožno bezpečne určiť; poškodený XML súbor ${file.name}.`);
      }
      if (document && String(document.companyId) === String(companyId)) {
        considerNumber(document.number);
        considerNumber(document.remoteNumber);
      }
    }
  }

  const databaseNumbers = await documentStore.getCompanyDocumentNumbers(companyId);
  databaseNumbers.forEach(considerNumber);
  return maxNumbers;
}

async function getMaximumDocumentSequence(companyId, numbering) {
  return (await getMaximumDocumentSequences(companyId, [numbering]))[0];
}

async function getNextLocalDocumentNumber(companyId, type, issueDateStr, settings) {
  const cSet = settings.perCompany?.[companyId] || {};
  const numbering = createNumberingSequence(type, issueDateStr, cSet);
  const maxNumber = await getMaximumDocumentSequence(companyId, numbering);
  const nextNumber = await appDataStore.allocateNextCounter(
    companyId,
    type,
    numbering.year,
    maxNumber,
  );
  return numbering.formatNumber(nextNumber);
}

async function reconcileCompanyNumberCounters() {
  const repaired = await appDataStore.reconcileNumberCountersOnce(
    async ({ companyId, documentType, year, currentValue }) => {
      if (!["CP", "ZP", "PP", "DP", "DDP", "DL", "OBJ"].includes(documentType)) {
        return currentValue;
      }
      const companySettings = runtimeSettings.perCompany?.[companyId] || {};
      const formatConfig = companySettings[`numbering_${documentType.toLowerCase()}`]
        || { format: "YYCCCC" };
      if (/M{2}|D{2}/i.test(String(formatConfig.format || ""))) {
        return currentValue;
      }
      const numbering = createNumberingSequence(
        documentType,
        `${year}-01-01`,
        { ...companySettings, accountingYear: year },
      );
      return getMaximumDocumentSequence(companyId, numbering);
    },
  );
  if (repaired > 0) {
    console.info(`Opravené číselníky firiem: zosúladených ${repaired} počítadiel s ich vlastnými dokladmi.`);
  }
}

app.get("/api/documents/numbering/next", async (req, res) => {
  const companyId = String(req.query.companyId || "").trim();
  if (!companyId) {
    return res.status(400).json({ error: "Vyberte firmu." });
  }
  if (!hasCompanyAccess(req, companyId)) {
    return res.status(403).json({ error: "K tejto firme nemáte prístup." });
  }

  try {
    const company = await appDataStore.getCompany(companyId);
    if (!company) return res.status(404).json({ error: "Vybraná firma neexistuje." });

    const issueDate = new Date().toISOString().slice(0, 10);
    const companySettings = runtimeSettings.perCompany?.[companyId] || {};
    const accountingYear = getCompanyAccountingYear(companyId, runtimeSettings);
    const types = [
      { type: "CP", label: "Cenová ponuka" },
      { type: "ZP", label: "Zálohová faktúra" },
      { type: "PP", label: "Faktúra (PP / FA / VF)" },
      { type: "DP", label: "Dobropis" },
      { type: "DDP", label: "Daňový doklad k prijatej platbe" },
      { type: "DL", label: "Dodací list" },
      { type: "OBJ", label: "Objednávka" },
    ];
    const numberings = types.map(({ type }) => createNumberingSequence(type, issueDate, companySettings));
    const highestNumbers = await getMaximumDocumentSequences(companyId, numberings);
    const rows = await Promise.all(types.map(async ({ type, label }, index) => {
      const numbering = numberings[index];
      const counter = await appDataStore.getCounter(companyId, type, numbering.year);
      return {
        type,
        label,
        year: numbering.year,
        nextNumber: numbering.formatNumber(getNextSequenceValue(highestNumbers[index], counter)),
      };
    }));
    res.json({ companyName: company.name || companyId, accountingYear, rows });
  } catch (error) {
    console.error(`Náhľad číslovania firmy ${companyId} zlyhal: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

function getDocumentNumberingType(doc) {
  const configuredType = String(doc.docType || "").trim().toUpperCase();
  const number = String(doc.number || "");
  const inferredType = ["DDP", "DP", "VF", "FA", "PP", "ZP", "CP", "DL", "OBJ"]
    .find((type) => number.includes(type));
  const type = configuredType || inferredType;
  if (!type) return null;
  return type === "FA" || type === "VF" ? "PP" : type;
}

async function reconcileNumberingAfterDelete(doc) {
  const companyId = String(doc.companyId || "");
  const type = getDocumentNumberingType(doc);
  if (!companyId || !type) return;

  const issueDate = String(doc.issueDate || doc.date || "").slice(0, 10);
  const companySettings = runtimeSettings.perCompany?.[companyId] || {};
  const accountingYear = normalizeAccountingYear(doc.accountingYear, issueDate.slice(0, 4));
  const numbering = createNumberingSequence(type, issueDate, {
    ...companySettings,
    accountingYear,
  });
  const currentCounter = await appDataStore.getCounter(companyId, type, numbering.year);
  if (currentCounter < 1) return;

  const highestRemainingNumber = await getMaximumDocumentSequence(companyId, numbering);
  const counterAfterDelete = getCounterAfterDelete(currentCounter, highestRemainingNumber);
  if (counterAfterDelete === currentCounter) return;

  const updated = await appDataStore.setCounterIfUnchanged(
    companyId,
    type,
    numbering.year,
    currentCounter,
    counterAfterDelete,
  );
  if (updated) {
    appDataStore.clearLegacyCounterForSequence(dataDir, companyId, type);
  }
}

// --- ULOŽENIE DOKUMENTU SO ZÁMKOM DODÁVATEĽA ---
function remoteQuotationContent(document) {
  let items = document.items?.item || [];
  if (!Array.isArray(items)) items = [items];

  const dateValue = (value) => {
    const timestamp = value ? new Date(value).getTime() : null;
    return Number.isFinite(timestamp) ? timestamp : null;
  };

  return JSON.stringify({
    issueDate: dateValue(document.issueDate),
    dueDate: dateValue(document.validUntil),
    note: buildFakturujDocumentNote(document),
    items: items.map((item) => ({
      name: String(item.description || ""),
      quantity: Number(item.quantity) || 0,
      unit: String(item.unit || "ks"),
      price: Number(item.price) || 0,
      vatRate: Number(item.vat) || 0,
      discount: Number(item.discount) || 0,
    })),
  });
}

function hasRemoteQuotationChanges(savedDocument, updatedDocument) {
  return remoteQuotationContent(savedDocument) !== remoteQuotationContent(updatedDocument);
}

app.post("/api/save-document", async (req, res) => {
  try {
    const { type, data } = req.body || {};
    const normalizedType = String(type || "").toUpperCase();
    if (!data || typeof data !== "object") {
      return res.status(400).json({ error: "Chýbajú údaje dokumentu." });
    }
    if (!data.companyId) {
      return res.status(400).json({ error: "Vyberte firmu pre dokument." });
    }
    if (!hasCompanyAccess(req, data.companyId)) {
      return res.status(403).json({ error: "K tejto firme nemáte pridelený prístup." });
    }
    for (const [field, label, maxLength] of [
      ["jobName", "Názov zákazky", 500],
      ["pbsReportNumber", "Číslo PBS správy", 64],
    ]) {
      if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
      if (typeof data[field] !== "string") {
        return res.status(400).json({ error: `${label} musí byť text.` });
      }
      data[field] = data[field].trim();
      if (data[field].length > maxLength) {
        return res.status(400).json({ error: `${label} môže mať najviac ${maxLength} znakov.` });
      }
    }

    if (normalizedType === "DP") {
      const parentDocumentId = String(data.parentDocument || "");
      const sourceDocument = readLocalXmlDocument(parentDocumentId);
      if (!sourceDocument) {
        return res.status(404).json({ error: "Pôvodná lokálna faktúra sa nenašla." });
      }
      const canonicalParentId = `${sourceDocument.companyId}_${sourceDocument.number}`;
      if (parentDocumentId !== canonicalParentId) {
        return res.status(400).json({ error: "Odkaz na pôvodnú faktúru nie je platný." });
      }

      let existingCreditNote = null;
      if (data.documentNumber) {
        existingCreditNote = readLocalXmlDocument(data.documentNumber);
        if (String(existingCreditNote?.docType || "").toUpperCase() !== "DP"
          || String(existingCreditNote.parentDocument || "") !== canonicalParentId) {
          return res.status(409).json({ error: "Uložený dobropis už nie je naviazaný na túto faktúru." });
        }
      }

      data.parentDocument = canonicalParentId;
      try {
        const validation = validateCreditNote(
          sourceDocument,
          data,
          listCreditNotesForParent(canonicalParentId, data.documentNumber),
        );
        data.summary = {
          ...(data.summary && typeof data.summary === "object" ? data.summary : {}),
          subtotal: `${validation.subtotal.toFixed(2)} €`,
          discountTotal: `${validation.discountTotal.toFixed(2)} €`,
          vatTotal: `${validation.vatTotal.toFixed(2)} €`,
          grandTotal: `${validation.creditTotal.toFixed(2)} €`,
          advancePayment: null,
          advanceRequested: null,
        };
        data.creditNoteReference = sourceDocument.number;
      } catch (error) {
        if (error instanceof RangeError) return res.status(400).json({ error: error.message });
        throw error;
      }
      data.docType = "DP";
      data.type = "Dobropis";
      data.remoteId = existingCreditNote?.remoteId || null;
      data.remoteNumber = existingCreditNote?.remoteNumber || null;
      data.remoteStatus = existingCreditNote?.remoteStatus || "OPEN";
      data.isPaid = false;
      data.isLocked = false;
    }

    const issueDateStr = data.issueDate || new Date().toISOString().split("T")[0];
    if (!data.documentNumber) {
      const company = await appDataStore.getCompany(data.companyId);
      if (!company) return res.status(404).json({ error: "Vybraná firma sa nenašla." });
      if (!isVatPayerType(company.vatPayerType)) {
        return res.status(400).json({
          error: "Najprv nastavte DPH status firmy v časti Moje firmy.",
        });
      }

      const vatPayerType = String(company.vatPayerType).toUpperCase();
      const companySnapshot = data.companySnapshot && typeof data.companySnapshot === "object"
        ? data.companySnapshot
        : {};
      data.companySnapshot = {
        ...company,
        ...companySnapshot,
        vatPayerType,
        vatTaxPeriod: vatPayerType === "VAT_PAYER" ? company.vatTaxPeriod || null : null,
      };
      let items = data.items?.item || [];
      if (!Array.isArray(items)) items = [items];
      if (!isVatPayer(data.companySnapshot)
        && items.some((item) => Number(item?.vat ?? item?.vatRate ?? 0) > 0)) {
        return res.status(400).json({
          error: "Firma nie je platiteľom DPH. Položky nového dokladu musia mať sadzbu DPH 0 %.",
        });
      }
    }

    if (type === "CP") {
      let existingDocument = null;
      if (data.documentNumber) {
        existingDocument = await documentStore.getByRouteId(data.documentNumber);
        if (existingDocument
          && String(existingDocument.companyId) !== String(data.companyId)) {
          return res.status(403).json({ error: "Dokument patrí inej firme." });
        }
        if (existingDocument?.remoteId) {
          if (LOCKED_QUOTATION_STATES.has(String(existingDocument.remoteStatus || "").toUpperCase())) {
            return res.status(409).json({
              error: "Cenová ponuka je schválená alebo už fakturovaná; jej obsah nemožno upraviť.",
            });
          }
          if (String(existingDocument.clientId) !== String(data.clientId)) {
            return res.status(409).json({
              error: "Odberateľa cenovej ponuky odoslanej do Fakturuj.si nemožno zmeniť.",
            });
          }
          data.remoteChangesPending = Boolean(
            existingDocument.remoteChangesPending === true
            || existingDocument.remoteChangesPending === "true"
            || hasRemoteQuotationChanges(existingDocument, data),
          );
        } else {
          delete data.remoteChangesPending;
        }
      }
      const needsLocalNumber = !data.documentNumber
        || String(existingDocument?.number || "").startsWith("CP-DRAFT-");
      data.accountingYear = existingDocument && !needsLocalNumber
        ? normalizeAccountingYear(existingDocument.accountingYear, issueDateStr.slice(0, 4))
        : getCompanyAccountingYear(String(data.companyId), runtimeSettings, issueDateStr.slice(0, 4));
      const localNumber = needsLocalNumber
        ? await getNextLocalDocumentNumber(String(data.companyId), "CP", issueDateStr, runtimeSettings)
        : null;
      const result = await documentStore.saveQuotation(
        data,
        req.session.user ? req.session.user.name : "Neznámy",
        localNumber,
      );
      return res.json({ success: true, ...result });
    }

    if (data.documentNumber) {
      const filePath = getFilePath(data.documentNumber);
      if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
      const parser = new XMLParser();
      const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
      
      const savedDocument = jsonObj.document;
      if (isRemoteInvoiceContentLocked(savedDocument)) {
        return res.status(409).json({
          error: "Vyúčtovacia faktúra už bola vytvorená vo Fakturuj.si. Jej obsah neupravujte; vystavte samostatný opravný doklad s odkazom na pôvodnú faktúru.",
        });
      }
      if (String(savedDocument.docType || "").toUpperCase() === "DP" && savedDocument.remoteId) {
        return res.status(409).json({
          error: "Dobropis už bol vytvorený vo Fakturuj.si. Jeho obsah nemožno upraviť.",
        });
      }
      if (String(savedDocument.docType || "").toUpperCase() === "ZP" && savedDocument.remoteId) {
        const pendingRemoteChanges = savedDocument.remoteChangesPending === true
          || savedDocument.remoteChangesPending === "true";
        if (!isAdminRequest(req)) {
          return res.status(403).json({ error: "Upraviť odoslanú zálohovú faktúru môže iba Administrátor." });
        }
        if (String(savedDocument.remoteStatus || "").toUpperCase() !== "CREATED" || !pendingRemoteChanges) {
          return res.status(409).json({
            error: "Najprv musí Administrátor vrátiť zálohovú faktúru do stavu „Vytvorená“.",
          });
        }
        const apiConfig = getApiConfig(savedDocument.companyId);
        if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API Fakturuj.si." });
        const remoteInvoice = await fetchRemoteAdvanceInvoice(savedDocument, apiConfig);
        const paymentSummary = await documentStore.getAdvancePaymentSummary(
          savedDocument.companyId,
          savedDocument.number,
        );
        if (paymentSummary.paymentCount > 0 || paymentSummary.paidTotal > 0
          || hasAdvanceInvoicePayments(remoteInvoice)) {
          return res.status(409).json({
            error: "Zálohovú faktúru s prijatou úhradou nemožno upraviť.",
          });
        }
        if (String(remoteInvoice.state || "").toUpperCase() !== "CREATED") {
          return res.status(409).json({
            error: "Stav zálohovej faktúry vo Fakturuj.si sa zmenil. Obnovte doklad a skúste znova.",
          });
        }
      }

      if ((jsonObj.document.isLocked === true || jsonObj.document.isLocked === "true")
        && !isAdminRequest(req)) {
        return res.status(403).json({ error: "Dokument je zamknutý." });
      }
      if (String(jsonObj.document.companyId) !== String(data.companyId)) {
          return res.status(403).json({ error: "Dodávateľa (firmu) nie je možné zmeniť pri už uloženom dokumente." });
      }

      const xmlObj = { document: { ...jsonObj.document, ...data, date: new Date().toISOString(), isLocked: jsonObj.document.isLocked } };
      delete xmlObj.document.documentNumber;
      fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build(xmlObj));
      return res.json({ success: true, documentNumber: data.documentNumber, updated: true });
    }

    data.accountingYear = getCompanyAccountingYear(
      String(data.companyId),
      runtimeSettings,
      issueDateStr.slice(0, 4),
    );
    const docsDir = path.join(dataDir, "documents", data.accountingYear);
    if (!fs.existsSync(docsDir)) fs.mkdirSync(docsDir, { recursive: true });

    let safeType = normalizedType === "FA" || normalizedType === "VF" ? "PP" : normalizedType;
    const companyId = data.companyId;
    
    const documentTypeLabel = safeType === "CP" ? "Cenová ponuka"
      : safeType === "ZP" ? "Zálohová faktúra"
        : safeType === "DP" ? "Dobropis"
          : "Faktúra";
    let documentNumber;
    let createdFile = false;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      documentNumber = await getNextLocalDocumentNumber(
        companyId,
        safeType,
        issueDateStr,
        runtimeSettings,
      );
      const safeFileName = documentNumber.replace(/\//g, "-");
      const filePath = path.join(docsDir, `${companyId}_${safeFileName}.xml`);
      const xmlObj = {
        document: {
          number: documentNumber,
          docType: safeType,
          type: documentTypeLabel,
          date: new Date().toISOString(),
          isLocked: false,
          createdBy: req.session.user ? req.session.user.name : "Neznámy",
          ...data,
          number: documentNumber,
          docType: safeType,
          type: documentTypeLabel,
          remoteStatus: safeType === "DP" ? "OPEN" : data.remoteStatus || "CREATED",
        },
      };
      try {
        fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build(xmlObj), { flag: "wx" });
        createdFile = true;
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    if (!createdFile) {
      throw new documentStore.DocumentStoreError(
        "Nepodarilo sa bezpečne prideliť jedinečné číslo dokladu. Skúste to znova.",
        409,
      );
    }
    res.json({ success: true, documentNumber: `${companyId}_${documentNumber}`, updated: false });
  } catch (error) {
    const status = error instanceof documentStore.DocumentStoreError ? error.status : 500;
    res.status(status).json({ error: error.message || "Nepodarilo sa uložiť dokument." });
  }
});

app.get("/api/documents", async (req, res) => {
  try {
    const yearParam = req.query.year || "all"; 
    const requestedCompanyId = String(req.query.companyId || "").trim();
    const isAdmin = isAdminRequest(req);
    const allowedCompanyIds = new Set(
      isAdmin ? [] : getUserCompanyIds(req.session.user, runtimeSettings),
    );
    if (requestedCompanyId && !isAdmin && !allowedCompanyIds.has(requestedCompanyId)) {
      return res.status(403).json({ error: "K tejto firme nemáte pridelený prístup." });
    }
    const baseDocsDir = path.join(dataDir, "documents");
    let documents = await documentStore.list(String(yearParam));
    const filterAccessibleDocuments = (entries) => entries.filter((document) => (
      (isAdmin || allowedCompanyIds.has(String(document.companyId)))
      && (!requestedCompanyId || String(document.companyId) === requestedCompanyId)
    ));
    if (!fs.existsSync(baseDocsDir)) return res.json(filterAccessibleDocuments(documents));
    const parser = new XMLParser();

    const processDir = (dirPath, archiveYear = null) => {
        if (!fs.existsSync(dirPath)) return;
        fs.readdirSync(dirPath).filter(f => f.endsWith(".xml")).forEach(file => {
            const doc = parser.parse(fs.readFileSync(path.join(dirPath, file), "utf8")).document;
            if (doc) {
                const docType = doc.docType
                  || (String(doc.number || "").includes("DDP") ? "DDP"
                    : String(doc.number || "").includes("DP") ? "DP"
                      : String(doc.number || "").includes("VF") ? "VF"
                        : String(doc.number || "").includes("PP") ? "PP"
                          : String(doc.number || "").includes("ZP") ? "ZP" : "CP");
                documents.push({ 
                    number: doc.number, 
                    docType,
                    type: doc.type, 
                    jobName: doc.jobName || "",
                    pbsReportNumber: doc.pbsReportNumber || "",
                    date: doc.issueDate || doc.date, 
                    accountingYear: String(doc.accountingYear || archiveYear || doc.issueDate?.slice(0, 4) || ""),
                    createdAt: doc.date,
                    grandTotal: doc.summary?.grandTotal || "0.00 €", clientId: doc.clientId, companyId: doc.companyId, 
                    advanceRequested: documentStore.getAdvanceInvoiceTotal(doc),
                    isLocked: doc.isLocked === true || doc.isLocked === "true", isPaid: doc.isPaid === true || doc.isPaid === "true", 
                    parentDocument: doc.parentDocument || null, createdBy: doc.createdBy || "Neznámy", 
                    remoteStatus: doc.remoteStatus || doc.state || doc.settlement?.state || (docType === "DP" ? "OPEN" : "CREATED"),
                    remoteId: doc.remoteId || null,
                    remoteNumber: doc.remoteNumber || null,
                    emailSentAt: doc.emailSentAt || null,
                    customerDeliveryMethod: doc.customerDeliveryMethod || null,
                    xmlDeliveryStatus: doc.xmlDeliveryStatus || null,
                    xmlDeliveryRecipient: doc.xmlDeliveryRecipient || null,
                    peppolStatus: doc.peppolStatus || null,
                    remoteTaxDocumentMayExist: doc.remoteTaxDocumentMayExist === true
                      || doc.remoteTaxDocumentMayExist === "true",
                    remotePaidTotal: Number(doc.remotePaidTotal) || 0,
                    taxDocumentNumber: doc.taxDocumentNumber || null,
                    state: doc.state || null,
                    settlement: doc.settlement || null,
                });
            }
        });
    };

    if (yearParam === "all") {
        processDir(baseDocsDir);
        fs.readdirSync(baseDocsDir)
          .filter((entry) => fs.statSync(path.join(baseDocsDir, entry)).isDirectory())
          .forEach((year) => processDir(path.join(baseDocsDir, year), year));
    } else {
      processDir(path.join(baseDocsDir, yearParam), yearParam);
    }

    const paymentSummaries = await documentStore.listAdvancePaymentSummaries();
    const summariesByKey = new Map(
      paymentSummaries.map((summary) => [
        `${summary.companyId}_${summary.advanceInvoiceNumber}`,
        summary,
      ]),
    );
    for (const doc of documents) {
      if (doc.docType !== "ZP") continue;
      const requestedAmount = documentStore.getAdvanceInvoiceTotal(doc);
      const summary = summariesByKey.get(`${doc.companyId}_${doc.number}`);
      const paidTotal = summary?.paidTotal
        ?? ((doc.isPaid === true || doc.isPaid === "true") ? requestedAmount : 0);
      doc.paidTotal = paidTotal;
      doc.remainingAmount = Math.max(0, Number((requestedAmount - paidTotal).toFixed(2)));
      if (summary?.paymentCount > 0) {
        doc.isPaid = doc.remainingAmount <= 0.001;
        doc.isLocked = true;
      }
    }

    documents.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || b.number.localeCompare(a.number));
    res.json(filterAccessibleDocuments(documents));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const getFilePath = (id) => {
  const docsDir = path.join(dataDir, "documents");
  if (!fs.existsSync(docsDir)) return null;
  const safeId = String(id).replace(/\//g, "-");
  let file = fs.readdirSync(docsDir).find(f =>
    f.endsWith(`_${id}.xml`) || f === `${id}.xml`
    || f.endsWith(`_${safeId}.xml`) || f === `${safeId}.xml`,
  );
  if (file) return path.join(docsDir, file);
  const years = fs.readdirSync(docsDir).filter(f => fs.statSync(path.join(docsDir, f)).isDirectory());
  for (const year of years) {
    const yearDir = path.join(docsDir, year);
    file = fs.readdirSync(yearDir).find(f =>
      f.endsWith(`_${id}.xml`) || f === `${id}.xml`
      || f.endsWith(`_${safeId}.xml`) || f === `${safeId}.xml`,
    );
    if (file) return path.join(yearDir, file);
  }
  return null;
};

async function renderDocumentPdf(documentId, companyId, cookieHeader) {
  const browser = await puppeteer.launch({ headless: "new" });
  try {
    const page = await browser.newPage();
    if (cookieHeader) {
      const cookies = cookieHeader.split(";").map((cookie) => {
        const [name, ...rest] = cookie.trim().split("=");
        return { name, value: rest.join("="), url: `http://localhost:${PORT}` };
      });
      await page.setCookie(...cookies);
    }

    const pdfUrl = `http://localhost:${PORT}/quotation.html?id=${encodeURIComponent(documentId)}`
      + `&companyId=${encodeURIComponent(companyId)}&generate_pdf=true`;
    await page.goto(pdfUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.emulateMediaType("print");
    await page.waitForFunction("window.isPdfReady === true", { timeout: 15000 });
    return Buffer.from(await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "15mm", bottom: "15mm", left: "15mm", right: "15mm" },
    }));
  } finally {
    await browser.close();
  }
}

app.get("/api/documents/:id", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    if (databaseDocument) {
      await addRemoteAdvanceInvoiceStatus(databaseDocument);
      if (String(databaseDocument.docType || "").toUpperCase() === "ZP") {
        Object.assign(databaseDocument, documentStore.getAdvanceInvoiceAmounts(databaseDocument));
      }
      return res.json(databaseDocument);
    }

    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const docType = doc.docType || "";
    if (docType === "ZP") {
      const summary = await documentStore.getAdvancePaymentSummary(doc.companyId, doc.number);
      const requestedAmount = documentStore.getAdvanceInvoiceTotal(doc);
      doc.paidTotal = summary.paidTotal;
      doc.remainingAmount = Math.max(0, Number((requestedAmount - summary.paidTotal).toFixed(2)));
      if (summary.paymentCount > 0) {
        doc.isPaid = doc.remainingAmount <= 0.001;
        doc.isLocked = true;
      }
      doc.payments = await documentStore.listAdvancePayments(doc.companyId, doc.number);
    }
    await addRemoteAdvanceInvoiceStatus(doc);
    if (docType === "ZP") {
      Object.assign(doc, documentStore.getAdvanceInvoiceAmounts(doc));
    }
    res.json(doc);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/documents/:id/payment-qr", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const docType = doc.docType
      || (String(doc.number || "").includes("ZP") ? "ZP"
        : String(doc.number || "").includes("VF") ? "VF"
          : String(doc.number || "").includes("PP") ? "PP"
            : "");
    if (!["ZP", "PP", "VF"].includes(docType)) {
      return res.status(400).json({ error: "Platobný QR kód je dostupný iba pre zálohové a vyúčtovacie faktúry." });
    }

    let amount;
    if (docType === "ZP") {
      const requestedAmount = documentStore.getAdvanceInvoiceTotal(doc);
      const paymentSummary = await documentStore.getAdvancePaymentSummary(doc.companyId, doc.number);
      amount = Math.max(0, Number((requestedAmount - paymentSummary.paidTotal).toFixed(2)));
    } else {
      amount = parseDocumentAmount(doc.remainingAmount ?? doc.summary?.grandTotal);
      if (doc.isPaid === true || doc.isPaid === "true") amount = 0;
    }
    if (amount <= 0) return res.json({ available: false, warning: false, reason: "Doklad nemá zostávajúcu sumu na úhradu." });

    const company = doc.companySnapshot || {};
    const iban = String(company.iban || "").replace(/[\s-]/g, "");
    if (!iban) {
      return res.json({ available: false, warning: true, reason: "QR kód sa nedá vytvoriť: v údajoch dodávateľa chýba IBAN." });
    }
    const currency = String(doc.currency || "EUR").toUpperCase();
    if (currency !== "EUR") {
      return res.json({ available: false, warning: true, reason: `QR platba PAY by square podporuje v tomto doklade menu EUR; doklad je v mene ${currency}.` });
    }

    const companySettings = runtimeSettings.perCompany?.[String(doc.companyId)] || {};
    const variableSymbol = doc.variableSymbol || String(doc.number || "").replace(/\D/g, "");
    const dueDate = String(doc.validUntil || "").slice(0, 10);
    const { dataUrl } = await generatePaymentQr({
      amount,
      beneficiaryName: company.name,
      iban,
      variableSymbol,
      constantSymbol: companySettings.constantSymbol || "0008",
      specificSymbol: doc.specificSymbol,
      paymentDueDate: /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : undefined,
      paymentNote: `Faktúra ${doc.number}`,
    });
    res.json({ available: true, dataUrl });
  } catch (error) {
    res.status(422).json({ error: `Platobný QR kód sa nepodarilo vytvoriť: ${error.message}` });
  }
});

app.post("/api/documents/:id/paid", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    if (databaseDocument) {
      return res.status(400).json({ error: "Cenovú ponuku nemožno označiť ako uhradenú." });
    }

    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const parser = new XMLParser(); const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    if (jsonObj.document.docType === "DDP") {
      return res.status(400).json({ error: "Daňový doklad k prijatej platbe nemožno označiť ako zaplatený." });
    }
    if (jsonObj.document.docType === "ZP") {
      const summary = await documentStore.getAdvancePaymentSummary(
        jsonObj.document.companyId,
        jsonObj.document.number,
      );
      if (req.body.paid === true || req.body.paid === "true") {
        return res.status(400).json({ error: "Úhradu zálohovej faktúry zaevidujte cez novú platbu." });
      }
      if (summary.paidTotal > 0) {
        return res.status(409).json({ error: "Zaevidovanú platbu nemožno odstrániť. Opravte ju účtovným dokladom." });
      }
    }
    const isAdmin = isAdminRequest(req);
    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true") && req.body.paid === false) {
      return res.status(403).json({ error: "Zaplatený doklad nemožno odomknúť bez administrátorského hesla." });
    }
    jsonObj.document.isPaid = req.body.paid;
    if (req.body.paid === true || req.body.paid === "true") {
      jsonObj.document.isLocked = true;
      const lockParentChain = (currentDoc) => {
        if (currentDoc.parentDocument) {
          const parentPath = getFilePath(currentDoc.parentDocument);
          if (parentPath) {
            const parentObj = parser.parse(fs.readFileSync(parentPath, "utf8"));
            if (parentObj.document.isLocked !== true && parentObj.document.isLocked !== "true") {
              parentObj.document.isLocked = true;
              fs.writeFileSync(parentPath, builder.build(parentObj));
              lockParentChain(parentObj.document);
            }
          }
        }
      };
      lockParentChain(jsonObj.document);
    }
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/documents/:id/payments", async (req, res) => {
  let remotePaymentAttempted = false;
  let remotePaymentAccepted = false;
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = getFilePath(req.params.id);
    if (!databaseDocument && !filePath) {
      return res.status(404).json({ error: "Zálohová faktúra sa nenašla." });
    }

    const parser = new XMLParser();
    const builder = new XMLBuilder({ format: true });
    const doc = databaseDocument
      || parser.parse(fs.readFileSync(filePath, "utf8")).document;
    if (doc.docType !== "ZP") {
      return res.status(400).json({ error: "Platby možno evidovať iba na zálohovej faktúre." });
    }

    const paymentSummary = await documentStore.getAdvancePaymentSummary(doc.companyId, doc.number);
    const companySettings = runtimeSettings.perCompany?.[String(doc.companyId)] || {};
    const apiMode = getFakturujApiMode(doc.companyId);
    const apiConfig = getApiConfig(doc.companyId);
    const isRemoteAdvanceInvoice = Boolean(doc.remoteId);
    if (isRemoteAdvanceInvoice && (!apiMode.enabled || !apiConfig)) {
      return res.status(409).json({
        error: "Táto zálohová faktúra je synchronizovaná s Fakturuj.si, ale API je vypnuté. Platbu nemožno bezpečne zaevidovať iba lokálne.",
      });
    }
    if (isRemoteAdvanceInvoice && companySettings.testMode !== false) {
      return res.status(400).json({
        error: "Zaevidovanie platby do Fakturuj.si je zablokované v testovacom režime.",
      });
    }
    if (!isRemoteAdvanceInvoice && apiMode.enabled && companySettings.testMode === false) {
      return res.status(409).json({
        error: "Najskôr synchronizujte zálohovú faktúru s Fakturuj.si. Platbu treba zaevidovať pri vzdialenom doklade, aby sa nevytvorilo duplicitné DDP.",
      });
    }

    const requestId = String(req.body?.requestId || crypto.randomUUID());
    const paymentDate = String(req.body?.paymentDate || "");
    const amount = Number(req.body?.amount);
    const vatPayer = isVatPayer(doc.companySnapshot);
    const canIssueTaxDocument = canIssueAdvancePaymentTaxDocument(doc.companySnapshot);
    const existing = await documentStore.getAdvancePaymentByRequestId(requestId);
    const localPayments = await documentStore.listAdvancePayments(doc.companyId, doc.number);
    let remotePayment = null;
    let invoiceTotal = Number(paymentSummary.invoiceTotal) > 0
      ? Number(paymentSummary.invoiceTotal)
      : documentStore.getAdvanceInvoiceTotal(doc);
    let taxDocumentNumber = null;

    if (isRemoteAdvanceInvoice) {
      const localOnlyPayment = localPayments.find((payment) =>
        payment.metadata?.source !== "fakturuj"
        || !payment.metadata?.remotePaymentId,
      );
      if (localOnlyPayment) {
        return res.status(409).json({
          error: "Táto zálohová faktúra má staršie lokálne evidovanú platbu. Pred synchronizáciou ďalšej platby treba zosúladiť ju s Fakturuj.si, aby nevzniklo duplicitné zaúčtovanie.",
        });
      }

      const remoteInvoice = await fetchRemoteAdvanceInvoice(doc, apiConfig);
      const remoteState = String(remoteInvoice.state || "").toUpperCase();
      if (["PAID", "CANCELED", "CONVERTED_TO_INVOICE"].includes(remoteState)) {
        return res.status(409).json({
          error: `Fakturuj.si eviduje zálohovú faktúru v stave ${remoteState}; ďalšiu platbu nemožno zaznamenať.`,
        });
      }
      const remoteTotal = parseDocumentAmount(
        remoteInvoice.sumToPay ?? invoiceTotal,
      );
      const remotePaidTotal = Number.isFinite(Number(remoteInvoice.paidTotal))
        ? Number(remoteInvoice.paidTotal)
        : remoteInvoice.payments.reduce(
          (total, payment) => total + Math.max(0, Number(payment.amount) || 0),
          0,
        );
      if (!Number.isFinite(remoteTotal) || remoteTotal <= 0
        || !Number.isFinite(remotePaidTotal) || remotePaidTotal < 0) {
        return res.status(502).json({
          error: "Fakturuj.si nevrátilo platnú sumu zálohovej faktúry a doterajších úhrad.",
        });
      }
      invoiceTotal = remoteTotal;

      const paymentRequest = buildAdvancePaymentRequest(doc.remoteId, {
        amount,
        paymentDate,
        requestId,
      });
      let paymentResponse;
      try {
        remotePaymentAttempted = true;
        paymentResponse = await axios.post(
          `${apiConfig.url.replace(/\/$/, "")}${paymentRequest.path}`,
          paymentRequest.body,
          {
            headers: {
              Authorization: `Bearer ${apiConfig.key}`,
              "Content-Type": "application/json",
              "Idempotency-Key": paymentRequest.idempotencyKey,
            },
            timeout: 30000,
          },
        );
        remotePaymentAccepted = true;
        remotePayment = parseAdvancePaymentResponse(paymentResponse.data);
      } catch (error) {
        const upstreamData = error.response?.data;
        const message = upstreamData
          ? (typeof upstreamData === "string"
            ? upstreamData
            : upstreamData.message || upstreamData.error || JSON.stringify(upstreamData))
          : error.message;
        const upstreamStatus = Number(error.response?.status);
        const status = upstreamStatus >= 400 && upstreamStatus < 500 ? upstreamStatus : 502;
        return res.status(status).json({
          error: `Platbu sa nepodarilo potvrdiť vo Fakturuj.si: ${message}`,
          retryWithSameRequestId: remotePaymentAttempted
            && (!error.response || error.response.status >= 500),
        });
      }
      taxDocumentNumber = null;
    } else {
      if (!Number.isFinite(invoiceTotal) || invoiceTotal <= 0) {
        return res.status(400).json({ error: "Zálohová faktúra nemá platnú sumu." });
      }
      const autoIssueTaxDocument = shouldAutomaticallyIssueAdvancePaymentTaxDocument(
        doc.companySnapshot,
        companySettings,
      );
      if (autoIssueTaxDocument) {
        if (!doc.companySnapshot?.name || !doc.clientSnapshot?.name) {
          return res.status(400).json({ error: "Na vytvorenie DDP chýba uložená snímka firmy alebo zákazníka." });
        }
        getAdvanceInvoiceTaxItems(doc);
      }
      const issueDate = new Date().toISOString().slice(0, 10);
      taxDocumentNumber = existing?.taxDocumentNumber
        || (autoIssueTaxDocument
          ? await getNextLocalDocumentNumber(String(doc.companyId), "DDP", issueDate, runtimeSettings)
          : null);
    }

    const recorded = await documentStore.recordAdvancePayment({
      companyId: doc.companyId,
      advanceInvoiceNumber: doc.number,
      invoiceTotal,
      amount,
      paymentDate,
      requestId,
      taxDocumentNumber,
      metadata: {
        source: isRemoteAdvanceInvoice ? "fakturuj" : "local",
        ...(remotePayment ? { remotePaymentId: remotePayment.paymentId } : {}),
        createdBy: req.session.user?.name || "Neznámy",
      },
    });

    const payment = recorded.payment;
    let taxDocumentId = null;
    if (payment.taxDocumentNumber && !isRemoteAdvanceInvoice) {
      taxDocumentId = persistAdvancePaymentTaxDocument(
        doc,
        payment,
        payment.taxDocumentNumber,
        vatPayer,
      );
    }

    const paidTotal = remotePayment?.paidTotal ?? recorded.paidTotal;
    const remainingAmount = remotePayment?.remaining ?? recorded.remainingAmount;
    const isPaid = remotePayment ? remotePayment.state === "PAID" : recorded.isPaid;
    const remoteTaxDocumentMayExist = isRemoteAdvanceInvoice
      && canIssueTaxDocument
      && ["PAID", "PARTIALLY_PAID"].includes(remotePayment.state);

    if (databaseDocument) {
      if (remotePayment) {
        await documentStore.updateRemoteStatus(req.params.id, remotePayment.state, {
          paidAt: remotePayment.paidAt,
          remoteTaxDocumentMayExist,
        });
      }
    } else {
      doc.paidTotal = paidTotal;
      doc.remainingAmount = remainingAmount;
      doc.isPaid = isPaid;
      doc.isLocked = true;
      if (remotePayment) {
        doc.remoteStatus = remotePayment.state;
        doc.remotePaidTotal = paidTotal;
        doc.remoteTaxDocumentMayExist = remoteTaxDocumentMayExist;
        doc.paidAt = remotePayment.paidAt
          ? new Date(remotePayment.paidAt).toISOString()
          : null;
      } else if (isPaid) {
        doc.paidAt = payment.paymentDate;
      }
      fs.writeFileSync(filePath, builder.build({ document: doc }));

      const lockParentChain = (currentDoc) => {
        if (!currentDoc.parentDocument) return;
        const parentPath = getFilePath(currentDoc.parentDocument);
        if (!parentPath) return;
        const parentObj = parser.parse(fs.readFileSync(parentPath, "utf8"));
        if (parentObj.document.isLocked !== true && parentObj.document.isLocked !== "true") {
          parentObj.document.isLocked = true;
          fs.writeFileSync(parentPath, builder.build(parentObj));
        }
        lockParentChain(parentObj.document);
      };
      lockParentChain(doc);
    }

    res.json({
      success: true,
      payment,
      paidTotal,
      remainingAmount,
      isPaid,
      state: remotePayment?.state || null,
      paymentSynchronized: Boolean(remotePayment),
      remoteTaxDocumentMayExist,
      taxDocumentId,
      taxDocumentNumber: payment.taxDocumentNumber,
      taxDocumentGenerated: Boolean(payment.taxDocumentNumber),
      taxDocumentPending: !isRemoteAdvanceInvoice && canIssueTaxDocument && !payment.taxDocumentNumber,
    });
  } catch (error) {
    if (remotePaymentAccepted) {
      return res.status(502).json({
        error: `Fakturuj.si platbu prijalo, ale lokálne údaje sa nepodarilo zosúladiť: ${error.message}. Zopakujte požiadavku bez zmeny údajov, aby sa použil rovnaký identifikátor platby.`,
        retryWithSameRequestId: true,
      });
    }
    const status = error instanceof RangeError ? 400
      : error instanceof documentStore.DocumentStoreError ? error.status : 500;
    res.status(status).json({ error: error.message });
  }
});

app.post("/api/documents/:id/payments/:paymentId/tax-document", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Zálohová faktúra sa nenašla." });

    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    if (doc.docType !== "ZP") {
      return res.status(400).json({ error: "DDP možno vystaviť iba k zálohovej faktúre." });
    }
    if (doc.remoteId) {
      return res.status(409).json({
        error: "Táto zálohová faktúra je synchronizovaná s Fakturuj.si. DDP musí vystaviť Fakturuj.si podľa zaznamenanej úhrady; lokálne DDP by mohlo vytvoriť duplicitný doklad.",
      });
    }
    if (!canIssueAdvancePaymentTaxDocument(doc.companySnapshot)) {
      return res.status(403).json({ error: "DDP k prijatej platbe môže vystaviť iba platiteľ DPH." });
    }
    if (!doc.companySnapshot?.name || !doc.clientSnapshot?.name) {
      return res.status(400).json({ error: "Na vytvorenie DDP chýba uložená snímka firmy alebo zákazníka." });
    }

    const payments = await documentStore.listAdvancePayments(doc.companyId, doc.number);
    const payment = payments.find((entry) => String(entry.id) === String(req.params.paymentId));
    if (!payment) return res.status(404).json({ error: "Platba sa nenašla." });
    getAdvanceInvoiceTaxItems(doc);

    const issueDate = new Date().toISOString().slice(0, 10);
    const requestedNumber = payment.taxDocumentNumber
      || await getNextLocalDocumentNumber(String(doc.companyId), "DDP", issueDate, runtimeSettings);
    const assignedPayment = await documentStore.assignAdvancePaymentTaxDocument({
      companyId: doc.companyId,
      advanceInvoiceNumber: doc.number,
      paymentId: payment.id,
      taxDocumentNumber: requestedNumber,
    });
    const taxDocumentId = persistAdvancePaymentTaxDocument(
      doc,
      assignedPayment,
      assignedPayment.taxDocumentNumber,
      true,
    );

    res.json({
      success: true,
      taxDocumentId,
      taxDocumentNumber: assignedPayment.taxDocumentNumber,
    });
  } catch (error) {
    const status = error instanceof documentStore.DocumentStoreError ? error.status : 500;
    res.status(status).json({ error: error.message });
  }
});

app.post("/api/documents/:id/lock", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    if (databaseDocument) {
      const isAdmin = isAdminRequest(req);
      const documentType = String(databaseDocument.docType || "").toUpperCase();
      if (req.body.lock === false && isAdmin && !canAdminUnlockDocument(documentType)) {
        return res.status(409).json({ error: "Vystavený daňový doklad nemožno odomknúť." });
      }
      if (!isAdmin && databaseDocument.isLocked && req.body.lock === false) {
        return res.status(403).json({ error: "Zamknutý dokument môže odomknúť iba administrátor." });
      }
      await documentStore.setLocked(req.params.id, req.body.lock);
      return res.json({ success: true });
    }

    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const parser = new XMLParser(); const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    const isAdmin = isAdminRequest(req);
    if (req.body.lock === false
      && !canAdminUnlockDocument(jsonObj.document.docType)) {
      return res.status(409).json({ error: "Vystavený daňový doklad nemožno odomknúť." });
    }
    if (jsonObj.document.docType === "ZP" && req.body.lock === false) {
      const summary = await documentStore.getAdvancePaymentSummary(
        jsonObj.document.companyId,
        jsonObj.document.number,
      );
      if (summary.paidTotal > 0 && !isAdmin) {
        return res.status(409).json({ error: "Zálohovú faktúru s evidovanými platbami nemožno odomknúť." });
      }
    }
    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true") && req.body.lock === false) {
      return res.status(403).json({ error: "Zaplatený doklad nemožno odomknúť bez administrátorského hesla." });
    }
    jsonObj.document.isLocked = req.body.lock;
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/documents/:id/payment", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    if (databaseDocument) {
      return res.status(400).json({ error: "Platby týmto spôsobom podporujú iba vyúčtovacie faktúry." });
    }

    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });

    const parser = new XMLParser();
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    const doc = jsonObj.document;
    const docType = String(doc.docType || "").toUpperCase()
      || (String(doc.number || "").includes("VF") ? "VF"
        : String(doc.number || "").includes("PP") ? "PP"
          : "");
    if (!["PP", "VF"].includes(docType) || !doc.remoteId) {
      return res.status(409).json({
        error: "Platbu možno synchronizovať iba pre vyúčtovaciu faktúru vytvorenú vo Fakturuj.si.",
      });
    }

    const paymentDate = String(req.body?.date || "");
    const paidAt = /^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
      ? Date.parse(`${paymentDate}T00:00:00.000Z`)
      : NaN;
    if (!Number.isSafeInteger(paidAt) || paidAt < 946684800000
      || new Date(paidAt).toISOString().slice(0, 10) !== paymentDate) {
      return res.status(400).json({ error: "Zadajte platný dátum prijatia platby." });
    }

    const paymentMethod = String(req.body?.paymentMethod || "").toUpperCase();
    const bankAccountIban = String(req.body?.bankAccountIban || "").trim();
    const reference = String(req.body?.reference || "").trim();
    const idempotencyKey = String(req.body?.idempotencyKey || "").trim();
    if (!/^[A-Z0-9._:-]{1,128}$/i.test(idempotencyKey)) {
      return res.status(400).json({ error: "Chýba platný idempotency kľúč pre bezpečné zaevidovanie platby." });
    }
    if (paymentMethod === "BANK_TRANSFER" && !bankAccountIban) {
      return res.status(400).json({ error: "Pri bankovom prevode vyberte účet, na ktorý platba prišla." });
    }

    const apiConfig = getApiConfig(doc.companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API Fakturuj.si." });

    const remoteInvoice = await fetchRemoteInvoice(doc, apiConfig);
    const remoteState = String(remoteInvoice.state || "").toUpperCase();
    if (["PAID", "CANCELED"].includes(remoteState)) {
      return res.status(409).json({ error: "Fakturuj.si už eviduje faktúru ako zaplatenú alebo stornovanú." });
    }
    const amount = getInvoiceRemainingAmount(remoteInvoice);
    if (amount <= 0) {
      return res.status(409).json({ error: "Fakturuj.si neeviduje žiadnu zostávajúcu sumu na úhradu." });
    }

    const paymentRequest = buildRemotePaymentRequest(docType, doc.remoteId, {
      amount,
      date: paidAt,
      paymentMethod,
      bankAccountIban: paymentMethod === "BANK_TRANSFER" ? bankAccountIban : "",
      reference,
    });
    const response = await axios.post(
      `${apiConfig.url.replace(/\/$/, "")}${paymentRequest.path}`,
      paymentRequest.body,
      {
        headers: {
          Authorization: `Bearer ${apiConfig.key}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        timeout: 30000,
      },
    );
    const remotePayment = response.data?.data || response.data;
    const remoteStatus = String(remotePayment.state || "").toUpperCase();
    if (!["PAID", "PARTIALLY_PAID"].includes(remoteStatus)) {
      throw new Error("Fakturuj.si nevrátilo platný stav faktúry po zaevidovaní úhrady.");
    }

    doc.remoteStatus = remoteStatus;
    doc.isPaid = remoteStatus === "PAID";
    doc.paidAt = remotePayment.paidAt || null;
    doc.remotePaymentDetails = {
      paymentId: remotePayment.id || "",
      amount,
      date: paymentDate,
      paymentMethod,
      bankAccountIban: paymentMethod === "BANK_TRANSFER" ? bankAccountIban : "",
      reference,
    };
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true, state: remoteStatus });
  } catch (err) {
    const status = err instanceof RangeError ? 400
      : err instanceof documentStore.DocumentStoreError ? err.status
        : err.response ? 502 : 500;
    const upstreamData = err.response?.data;
    const message = upstreamData
      ? (typeof upstreamData === "string" ? upstreamData : upstreamData.message || upstreamData.error || JSON.stringify(upstreamData))
      : err.message;
    res.status(status).json({ error: message });
  }
});

app.post("/api/documents/:id/state", async (req, res) => {
  try {
    const { state, paidAt } = req.body;
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    if (databaseDocument) {
      const docType = databaseDocument.docType || "CP";
      if (docType === "ZP" && ["PAID", "PARTIALLY_PAID"].includes(state)) {
        return res.status(409).json({
          error: "Skutočnú úhradu zálohovej faktúry zaevidujte cez „Zaevidovať platbu“. Tento krok vytvorí záznam úhrady a pri synchronizovanej ZP ho odošle do Fakturuj.si.",
        });
      }
      if (["PP", "VF"].includes(docType) && databaseDocument.remoteId && state === "PAID") {
        return res.status(409).json({
          error: "Pre zaplatenie vyúčtovacej faktúry zaevidujte skutočnú platbu vrátane dátumu a údajov o úhrade.",
        });
      }
      const stateError = docType === "CP"
        ? getQuotationStateChangeError(
          databaseDocument.remoteStatus,
          state,
          isAdminRequest(req),
        )
        : null;
      if (stateError) return res.status(stateError.status).json({ error: stateError.error });

      let resolvedPaidAt = paidAt;
      if (docType === "ZP") {
        const paymentOptions = await getAdvanceInvoiceStatePaymentOptions(databaseDocument, state);
        if (paymentOptions.error) {
          return res.status(paymentOptions.error.status).json({ error: paymentOptions.error.error });
        }
        if (paymentOptions.paidAt !== undefined) resolvedPaidAt = paymentOptions.paidAt;
      }

      let stateUpdateOptions = {};
      if (docType === "ZP" && state === "CREATED" && databaseDocument.remoteId
        && String(databaseDocument.remoteStatus || "").toUpperCase() !== "CREATED") {
        const validation = await validateAdvanceInvoiceReset(databaseDocument, req);
        if (validation.error) {
          return res.status(validation.error.status).json({ error: validation.error.error });
        }
        stateUpdateOptions = { remoteChangesPending: true, clearEmailSentAt: true };
      }

      const stateRequest = buildRemoteStateRequest(
        docType,
        state,
        databaseDocument.remoteId,
        { paidAt: resolvedPaidAt },
      );
      if (stateRequest) {
        const apiConfig = getApiConfig(databaseDocument.companyId);
        if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });
        await axios.patch(`${apiConfig.url.replace(/\/$/, "")}${stateRequest.path}`, stateRequest.body, {
          headers: {
            Authorization: `Bearer ${apiConfig.key}`,
            "Content-Type": "application/json",
          },
        });
      }
      await documentStore.updateRemoteStatus(req.params.id, state, {
        ...stateUpdateOptions,
        ...(docType === "ZP" ? { paidAt: state === "PAID" ? Number(resolvedPaidAt) : null } : {}),
      });
      return res.json({ success: true });
    }

    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    
    const parser = new XMLParser(); 
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    const doc = jsonObj.document;
    const docType = doc.docType
      || (String(doc.number || "").includes("DDP") ? "DDP"
        : String(doc.number || "").includes("VF") ? "VF"
          : String(doc.number || "").includes("PP") ? "PP"
            : String(doc.number || "").includes("ZP") ? "ZP"
              : "CP");
    if (docType === "ZP" && ["PAID", "PARTIALLY_PAID"].includes(state)) {
      return res.status(409).json({
        error: "Skutočnú úhradu zálohovej faktúry zaevidujte cez „Zaevidovať platbu“. Tento krok vytvorí záznam úhrady a pri synchronizovanej ZP ho odošle do Fakturuj.si.",
      });
    }
    if (["PP", "VF"].includes(docType) && doc.remoteId && state === "PAID") {
      return res.status(409).json({
        error: "Pre zaplatenie vyúčtovacej faktúry zaevidujte skutočnú platbu vrátane dátumu a údajov o úhrade.",
      });
    }
    const stateError = docType === "CP"
      ? getQuotationStateChangeError(
        doc.remoteStatus,
        state,
        isAdminRequest(req),
      )
      : null;
    if (stateError) return res.status(stateError.status).json({ error: stateError.error });

    let resolvedPaidAt = paidAt;
    if (docType === "ZP") {
      const paymentOptions = await getAdvanceInvoiceStatePaymentOptions(doc, state);
      if (paymentOptions.error) {
        return res.status(paymentOptions.error.status).json({ error: paymentOptions.error.error });
      }
      if (paymentOptions.paidAt !== undefined) resolvedPaidAt = paymentOptions.paidAt;
    }
    const stateRequest = buildRemoteStateRequest(docType, state, doc.remoteId, { paidAt: resolvedPaidAt });
    let advanceInvoiceReset = false;
    if (docType === "ZP" && state === "CREATED" && doc.remoteId
      && String(doc.remoteStatus || "").toUpperCase() !== "CREATED") {
      const validation = await validateAdvanceInvoiceReset(doc, req);
      if (validation.error) {
        return res.status(validation.error.status).json({ error: validation.error.error });
      }
      advanceInvoiceReset = true;
    }
    if (stateRequest) {
      const apiConfig = getApiConfig(doc.companyId);
      if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });
      await axios.patch(`${apiConfig.url.replace(/\/$/, "")}${stateRequest.path}`, stateRequest.body, {
        headers: {
          Authorization: `Bearer ${apiConfig.key}`,
          "Content-Type": "application/json",
        },
      });
    }

    doc.remoteStatus = state;
    if (docType === "ZP") {
      doc.paidAt = state === "PAID" && Number.isSafeInteger(Number(resolvedPaidAt))
        ? new Date(Number(resolvedPaidAt)).toISOString()
        : null;
    }
    if (advanceInvoiceReset) {
      doc.remoteChangesPending = true;
      doc.emailSentAt = null;
    }
    if (["ZP", "PP", "VF"].includes(docType)) {
      doc.isPaid = state === "PAID";
      if (state === "PAID" || state === "PARTIALLY_PAID") doc.isLocked = true;
    }
    if (docType === "ZP" && doc.remoteId && state === "PAID") {
      doc.remoteTaxDocumentMayExist = true;
    }
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (err) {
    const status = err instanceof RangeError ? 400
      : err instanceof documentStore.DocumentStoreError ? err.status
        : err.response ? 502 : 500;
    const upstreamData = err.response?.data;
    const message = upstreamData
      ? (typeof upstreamData === "string" ? upstreamData : upstreamData.message || upstreamData.error || JSON.stringify(upstreamData))
      : err.message;
    res.status(status).json({ error: message });
  }
});

app.post("/api/documents/:id/mark-sent-to-customer", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) {
      return res.status(404).json({ error: "Dokument sa nenašiel." });
    }

    const jsonObj = filePath
      ? new XMLParser().parse(fs.readFileSync(filePath, "utf8"))
      : null;
    const doc = databaseDocument || jsonObj.document;
    const apiConfig = getApiConfig(doc.companyId);
    const companySettings = runtimeSettings.perCompany?.[String(doc.companyId)] || {};
    if (apiConfig && companySettings.testMode === false && !doc.remoteId
      && ["CP", "ZP", "PP", "VF", "DP"].includes(getRemoteDocumentType(doc))) {
      return res.status(409).json({
        error: "Najskôr synchronizujte doklad s Fakturuj.si a až potom ho označte ako odoslaný zákazníkovi.",
      });
    }
    // Odoslanie zákazníkovi je lokálny stav aplikácie a zámerne sa nesynchronizuje do Fakturuj.si.
    const sentAt = doc.emailSentAt || new Date().toISOString();
    if (!doc.emailSentAt) {
      if (databaseDocument) {
        const updated = await documentStore.setEmailDelivery(req.params.id, {
          emailSentAt: sentAt,
          customerDeliveryMethod: "manual",
        });
        if (!updated) return res.status(404).json({ error: "Dokument sa nenašiel." });
      } else {
        doc.emailSentAt = sentAt;
        doc.customerDeliveryMethod = "manual";
        fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build(jsonObj));
      }
    }

    return res.json({ success: true, emailSentAt: sentAt });
  } catch (error) {
    const status = error instanceof documentStore.DocumentStoreError ? error.status : 500;
    return res.status(status).json({ error: error.message });
  }
});

app.delete("/api/documents/:id", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) {
      return res.status(404).json({ error: "Nenájdené" });
    }

    const fileDocument = filePath
      ? new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document
      : null;
    const doc = databaseDocument || fileDocument;
    const isAdmin = isAdminRequest(req);
    const docType = String(doc.docType || "").toUpperCase()
      || (String(doc.number || "").includes("CP") ? "CP"
        : String(doc.number || "").includes("ZP") ? "ZP"
          : String(doc.number || "").includes("PP") ? "PP" : "");

    if (docType === "CP"
      && hasLinkedChildDocument(
        path.join(dataDir, "documents"),
        `${doc.companyId}_${doc.number}`,
      )) {
      return res.status(409).json({
        error: "Cenovú ponuku previazanú s ďalším dokladom nemožno vymazať.",
      });
    }
    if (doc.isLocked === true || doc.isLocked === "true") {
      return res.status(403).json({ error: "Dokument je zamknutý." });
    }
    if (!databaseDocument && !isAdmin && (doc.isPaid === true || doc.isPaid === "true")) {
      return res.status(403).json({ error: "Dokument je zaplatený. Pre vymazanie použite Administrátora." });
    }

    let remoteDeleteConfirmed = false;
    if (doc.remoteId) {
      const resourceByType = {
        CP: "quotations",
        ZP: "advance-invoices",
        PP: "invoices",
        VF: "invoices",
        FA: "invoices",
      };
      const resource = resourceByType[docType];
      if (!resource) {
        return res.status(409).json({
          error: "Mazanie prepojeného dokladu tohto typu cez API nie je podporované; lokálny doklad nebol vymazaný.",
        });
      }

      const apiConfig = getApiConfig(doc.companyId);
      if (!apiConfig) {
        return res.status(400).json({
          error: "Chýba API konfigurácia; lokálny doklad nebol vymazaný.",
        });
      }

      const baseUrl = apiConfig.url.replace(/\/$/, "");
      try {
        await axios.delete(
          `${baseUrl}/${resource}/${encodeURIComponent(doc.remoteId)}`,
          { headers: { Authorization: `Bearer ${apiConfig.key}` } },
        );
        remoteDeleteConfirmed = true;
      } catch (error) {
        if (error.response?.status === 404) {
          remoteDeleteConfirmed = true;
        } else {
          const details = error.response?.data;
          const detail = details
            ? typeof details === "string" ? details : JSON.stringify(details)
            : error.message;
          const remoteStatus = error.response?.status;
          console.error(
            "Fakturuj.si odmietol vymazanie dokladu:",
            remoteStatus || error.code || error.message,
          );
          const status = remoteStatus >= 400 && remoteStatus < 500 ? remoteStatus : 502;
          return res.status(status).json({
            error: `Doklad sa nepodarilo vymazať vo Fakturuj.si; lokálny doklad nebol vymazaný. ${detail}`,
          });
        }
      }
    }

    if (databaseDocument) {
      const deleted = await documentStore.deleteUnissued(req.params.id, remoteDeleteConfirmed);
      if (!deleted) return res.status(404).json({ error: "Nenájdené" });
    } else {
      fs.unlinkSync(filePath);
    }

    await reconcileNumberingAfterDelete(doc);
    res.json({ success: true });
  } catch (error) {
    const status = error instanceof documentStore.DocumentStoreError ? error.status : 500;
    res.status(status).json({ error: error.message });
  }
});

app.delete("/api/admin/documents", async (req, res) => {
  if (!isAdminRequest(req)) {
    return res.status(403).json({ error: "Túto akciu môže vykonať iba Administrátor." });
  }

  const companyId = String(req.body?.companyId || "").trim();
  if (!companyId) {
    return res.status(400).json({ error: "Vyberte firmu, ktorej dokumenty chcete vymazať." });
  }

  try {
    const documentsDir = path.join(dataDir, "documents");
    const directories = fs.existsSync(documentsDir)
      ? [
          documentsDir,
          ...fs.readdirSync(documentsDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => path.join(documentsDir, entry.name)),
        ]
      : [];
    const xmlParser = new XMLParser();
    const xmlFiles = directories.flatMap((directory) =>
      fs.readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile()
          && path.extname(entry.name).toLowerCase() === ".xml")
        .map((entry) => path.join(directory, entry.name)),
    ).filter((filePath) => {
      const document = xmlParser.parse(fs.readFileSync(filePath, "utf8")).document;
      return String(document?.companyId ?? "") === companyId;
    });
    appDataStore.clearLegacyCountersForCompany(dataDir, companyId);
    const databaseCounts = await documentStore.deleteAllDocuments(companyId);

    let deletedXmlFiles = 0;
    const fileErrors = [];
    for (const filePath of xmlFiles) {
      try {
        fs.unlinkSync(filePath);
        deletedXmlFiles++;
      } catch (error) {
        fileErrors.push(`${path.basename(filePath)}: ${error.message}`);
      }
    }

    if (fileErrors.length > 0) {
      return res.status(500).json({
        success: false,
        deleted: { database: databaseCounts.documents, xml: deletedXmlFiles },
        error: `Časť XML dokumentov sa nepodarilo vymazať: ${fileErrors.join("; ")}`,
      });
    }

    res.json({
      success: true,
      deleted: { database: databaseCounts.documents, xml: deletedXmlFiles },
    });
  } catch (error) {
    console.error("Hromadné mazanie lokálnych dokumentov zlyhalo:", error.message);
    res.status(500).json({ error: "Lokálne dokumenty sa nepodarilo vymazať." });
  }
});

// --- SYNCHRONIZÁCIA S NÁHĽADOM (DIFF) ---
app.post("/api/sync/clients/preview", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}` };
    const baseUrl = apiConfig.url.replace(/\/$/, "");
    
    let localClients = await appDataStore.getClients();
    if (!isAdminRequest(req)) {
      const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
      localClients = localClients.filter((client) => canAccessClient(client, allowedCompanyIds));
    }
    const response = await axios.get(`${baseUrl}/clients?limit=100`, { headers });
    const remoteClients = response.data.data || [];

    let conflicts = [], newFromRemote = [], newFromLocal = [];

    for (const remote of remoteClients) {
      let local = localClients.find(c => 
          (c.fakturujIds && c.fakturujIds[companyId] && Object.values(c.fakturujIds[companyId]).includes(remote._id)) || 
          (remote.ico && c.ico === remote.ico) || (remote.dic && c.dic === remote.dic)
      );

      if (local) {
        let diffs = {};
        let rPhone = remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "";
        let rFields = { name: remote.companyName || "", ico: remote.ico || "", dic: remote.dic || "", icDph: remote.icDph || "", email: remote.email || "", phone: rPhone, address: remote.street || "", city: remote.city || "", zip: remote.postalCode || "", iban: remote.iban || "", swift: remote.swift || "" };
        let lFields = { name: local.name || "", ico: local.ico || "", dic: local.dic || "", icDph: local.icDph || "", email: local.email || "", phone: local.phone || "", address: local.address || "", city: local.city || "", zip: local.zip || "", iban: local.iban || "", swift: local.swift || "" };

        for (let key in rFields) {
          if (rFields[key] !== lFields[key]) diffs[key] = { local: lFields[key], remote: rFields[key] };
        }
        if (Object.keys(diffs).length > 0) conflicts.push({ id: local.id, remoteId: remote._id, name: local.name, diffs });
      } else {
        newFromRemote.push({ name: remote.companyName, ico: remote.ico, email: remote.email, phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "", remoteId: remote._id, role: remote.clientType === "SUPPLIER" ? "supplier" : "client" });
      }
    }

      localClients.forEach(local => {
        if (!local.roles) return;
        local.roles.forEach(role => {
            const foundRemote = remoteClients.find(r => {
                const typeMatches = (role === "supplier" && r.clientType === "SUPPLIER")
                                 || (role === "client" && r.clientType !== "SUPPLIER");
                const identMatches = (r.ico && local.ico && String(r.ico).trim() === String(local.ico).trim())
                                  || (r.dic && local.dic && String(r.dic).trim() === String(local.dic).trim())
                                  || (r.companyName && local.name && r.companyName.toLowerCase() === local.name.toLowerCase());
                return typeMatches && identMatches;
            });
            if (!foundRemote) newFromLocal.push({ id: local.id, name: local.name, role });
        });
    });

    res.json({ success: true, conflicts, newFromRemote, newFromLocal });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/sync/clients/apply", async (req, res) => {
  try {
    const { companyId, resolutions, importedClients, exportedClients } = req.body;
    if (!companyId) {
      return res.status(400).json({ error: "Vyberte firmu pre synchronizáciu." });
    }
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) {
      return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });
    }
    if (!Array.isArray(resolutions) || !Array.isArray(importedClients)
      || (exportedClients !== undefined && !Array.isArray(exportedClients))) {
      return res.status(400).json({ error: "Údaje synchronizácie klientov nemajú správny formát." });
    }
    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localClients = await appDataStore.getClients();
    if (!isAdminRequest(req)) {
      const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
      localClients = localClients.filter((client) => canAccessClient(client, allowedCompanyIds));
    }
    let pushErrors = [];
    const syncableClientFields = new Set([
      "name", "ico", "dic", "icDph", "email", "phone", "address", "city", "zip", "iban", "swift",
    ]);

    for (const item of resolutions) {
      let local = localClients.find(c => String(c.id) === String(item.id));
      if (!local) continue;

      for (let key in item.choices) {
        if (!syncableClientFields.has(key) || !["local", "remote"].includes(item.choices[key])) {
          return res.status(400).json({ error: "Synchronizácia obsahuje nepovolené pole klienta." });
        }
        if (item.choices[key] === "local") local[key] = item.localValues[key];
        else local[key] = item.remoteValues[key];
      }

      const apiType = local.roles.includes("supplier") ? "SUPPLIER" : "CLIENT";
      const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
      if (local.ico) payload.ico = local.ico; if (local.dic) payload.dic = local.dic; if (local.icDph) payload.icDph = local.icDph;
      if (local.email) payload.email = local.email; if (local.address) payload.street = local.address; if (local.city) payload.city = local.city;
      if (local.zip) payload.postalCode = local.zip; if (local.iban) payload.iban = local.iban.replace(/\s+/g, ''); if (local.swift) payload.swift = local.swift.trim().toUpperCase();
      if (local.defaultNote) payload.note = local.defaultNote;
      if (local.phone) {
        const clean = local.phone.replace(/\D/g, '');
        if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
      }

      try {
        if (item.remoteId) await axios.patch(`${baseUrl}/clients/${item.remoteId}`, payload, { headers });
        else await axios.post(`${baseUrl}/clients`, payload, { headers });
        await sleep(800);
      } catch (err) { pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`); }
    }

    for (const nc of importedClients) {
      if (!localClients.find(c => c.ico === nc.ico && c.name === nc.name)) {
        localClients.push({
          id: Date.now().toString(),
          roles: [nc.role],
          name: nc.name,
          ico: nc.ico,
          email: nc.email,
          phone: nc.phone,
          allowedCompanies: [String(companyId)],
          fakturujIds: { [companyId]: { [nc.role]: nc.remoteId } },
        });
      }
    }

    if (exportedClients && exportedClients.length > 0) {
        for (const ec of exportedClients) {
            let local = localClients.find(c => String(c.id) === String(ec.id));
            if (!local) continue;
            const apiType = ec.role === "supplier" ? "SUPPLIER" : "CLIENT";
            const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
            if (local.ico) payload.ico = local.ico; if (local.dic) payload.dic = local.dic; if (local.icDph) payload.icDph = local.icDph;
            if (local.email) payload.email = local.email; if (local.address) payload.street = local.address; if (local.city) payload.city = local.city;
            if (local.zip) payload.postalCode = local.zip; if (local.iban) payload.iban = local.iban.replace(/\s+/g, ''); if (local.swift) payload.swift = local.swift.trim().toUpperCase();
            if (local.defaultNote) payload.note = local.defaultNote;
            if (local.phone) {
                const clean = local.phone.replace(/\D/g, '');
                if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
            }
            try {
                const postRes = await axios.post(`${baseUrl}/clients`, payload, { headers });
                const newId = postRes.data.id || postRes.data._id || postRes.data.data?.id || postRes.data.data?._id;
                if (newId) { if (!local.fakturujIds) local.fakturujIds = {}; if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {}; local.fakturujIds[companyId][ec.role] = newId; }
                await sleep(800);
            } catch (err) { pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`); }
        }
    }

    for (const client of localClients) await appDataStore.saveClient(client);
    res.json({ success: true, message: `Zmeny boli uložené. ${pushErrors.length > 0 ? 'Chyby: ' + pushErrors.join(', ') : ''}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
 
// --- RÝCHLA SYNCHRONIZÁCIA (bez náhľadu) ---
app.post("/api/sync/clients", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localClients = await appDataStore.getClients();
    if (!isAdminRequest(req)) {
      const allowedCompanyIds = getUserCompanyIds(req.session.user, runtimeSettings);
      localClients = localClients.filter((client) => canAccessClient(client, allowedCompanyIds));
    }
    
    // OPRAVA: Vrátené na limit=100, aby API nehádzalo 400 Bad Request
    const remoteRes = await axios.get(`${baseUrl}/clients?limit=100`, { headers });
    const remoteClients = remoteRes.data.data || [];

    let created = 0, imported = 0, errors = [];

    // 1) Push all local clients that are missing in remote
    for (const local of localClients) {
      if (!local.roles) continue;
      for (const role of local.roles) {
        // Namiesto spoliehania sa na lokálne ID, overíme reálnu existenciu v remote
        const foundRemote = remoteClients.find(r => {
            const typeMatches = (role === "supplier" && r.clientType === "SUPPLIER")
                             || (role === "client" && r.clientType !== "SUPPLIER");
            const identMatches = (r.ico && local.ico && String(r.ico).trim() === String(local.ico).trim())
                              || (r.dic && local.dic && String(r.dic).trim() === String(local.dic).trim())
                              || (r.companyName && local.name && r.companyName.toLowerCase() === local.name.toLowerCase());
            return typeMatches && identMatches;
        });

        if (foundRemote) {
            // Ak existuje, len si lokálne uložíme správne ID (pre budúce použitie)
            if (!local.fakturujIds) local.fakturujIds = {};
            if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {};
            local.fakturujIds[companyId][role] = foundRemote._id;
            continue;
        }

        const apiType = role === "supplier" ? "SUPPLIER" : "CLIENT";
        const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
        if (local.ico) payload.ico = local.ico;
        if (local.dic) payload.dic = local.dic;
        if (local.icDph) payload.icDph = local.icDph;
        if (local.email) payload.email = local.email;
        if (local.address) payload.street = local.address;
        if (local.city) payload.city = local.city;
        if (local.zip) payload.postalCode = local.zip;
        if (local.iban) payload.iban = local.iban.replace(/\s+/g, "");
        if (local.swift) payload.swift = local.swift.trim().toUpperCase();
        if (local.defaultNote) payload.note = local.defaultNote;
        if (local.phone) {
          const clean = local.phone.replace(/\D/g, "");
          if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
        }
                try {
          let response;
          try {
            response = await axios.post(`${baseUrl}/clients`, payload, { headers });
          } catch (err) {
            if (err.response && err.response.status === 429) {
              const waitTime = parseInt(err.response.headers['retry-after'] || "15") * 1000;
              console.log(`Rate limit (klienti). Čakám ${waitTime}ms...`);
              await sleep(waitTime);
              response = await axios.post(`${baseUrl}/clients`, payload, { headers }); // Skúsime znova po čakaní
            } else {
              throw err;
            }
          }

          // ULOŽENIE ID (toto ti chýbalo)
          const newId = response.data.id || response.data._id || response.data.data?.id || response.data.data?._id;
          if (newId) {
            if (!local.fakturujIds) local.fakturujIds = {};
            if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {};
            local.fakturujIds[companyId][role] = newId;
            created++;
          }
          await sleep(800);
        } catch (err) {
          errors.push(`${local.name}/${role}: ${err.response?.data ? JSON.stringify(err.response.data) : err.message}`);
        }
      }
    }

    // 2) Import clients that exist remotely but not locally
    for (const remote of remoteClients) {
      const alreadyLocal = localClients.find(c =>
        (c.fakturujIds?.[companyId] && Object.values(c.fakturujIds[companyId]).includes(remote._id)) ||
        (remote.ico && c.ico && String(remote.ico).trim() === String(c.ico).trim()) ||
        (remote.dic && c.dic && String(remote.dic).trim() === String(c.dic).trim()) ||
        (remote.companyName && c.name && remote.companyName.toLowerCase() === c.name.toLowerCase())
      );
      if (alreadyLocal) continue;
      const role = remote.clientType === "SUPPLIER" ? "supplier" : "client";
      localClients.push({
        id: Date.now().toString() + Math.floor(Math.random() * 1000),
        roles: [role],
        name: remote.companyName || "",
        ico: remote.ico || "", dic: remote.dic || "", icDph: remote.icDph || "",
        email: remote.email || "", address: remote.street || "", city: remote.city || "",
        zip: remote.postalCode || "", iban: remote.iban || "", swift: remote.swift || "",
        phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "",
        allowedCompanies: [String(companyId)],
        fakturujIds: { [companyId]: { [role]: remote._id } }
      });
      imported++;
    }

    for (const client of localClients) await appDataStore.saveClient(client);
    res.json({ success: true, message: `Synchronizácia hotová. Vytvorených: ${created}, importovaných: ${imported}.${errors.length ? " Chyby: " + errors.join("; ") : ""}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Pomocná funkcia na bezpečné stiahnutie položiek z API
async function fetchRemoteItems(baseUrl, companyId, headers) {
    let remoteItems = [];
    let offset = 0, fetchMore = true;
    while (fetchMore) {
      const rRes = await axios.get(`${baseUrl}/warehouse-items?companyId=${companyId}&limit=100&offset=${offset}`, { headers });
      let data = [];
      if (rRes.data && Array.isArray(rRes.data.data)) data = rRes.data.data;
      else if (rRes.data && Array.isArray(rRes.data)) data = rRes.data;
      else if (rRes.data && Array.isArray(rRes.data.items)) data = rRes.data.items;
      
      if (data.length > 0) { remoteItems = remoteItems.concat(data); offset += 100; }
      if (data.length < 100) fetchMore = false;
      await sleep(500);
    }
    return remoteItems;
}

// 1. OBOJSMERNÁ SYNCHRONIZÁCIA
app.post("/api/sync/items/sync", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.body?.companyId);
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localItems = await appDataStore.getCatalogItems(companyId);
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    let remoteMap = {};
    remoteItems.forEach(r => { if (r.code) remoteMap[r.code] = r; });

    let created = 0, updated = 0, pulled = 0, errors = [];

    for (let i = 0; i < localItems.length; i++) {
        const localItem = localItems[i];
        const code = String(localItem["Kód"] || "").trim();
        if (!code) continue;

        const remote = remoteMap[code];
        if (remote) {
            if (localItem.localChanged) {
                // LOKÁLNA ZMENA -> Odoslať do Fakturuj.si
                let priceObj = {}, vatObj = {};
                if (localItem["Ceny"]) {
                    for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
                }
                const payloadPatch = { name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", price: priceObj, vatRate: vatObj };
                try { 
                    await axios.patch(`${baseUrl}/warehouse-items/${remote._id || remote.id}`, payloadPatch, { headers }); 
                    updated++;
                    localItems[i].localChanged = false; // Reset flagu
                } catch (e) { errors.push(`Update ${code}: ${e.message}`); }
                await sleep(700);
            } else {
                // ŽIADNA LOKÁLNA ZMENA -> Stiahnuť z Fakturuj.si (prepísať lokálne)
                let ceny = {};
                if (remote.price) { for (let curr in remote.price) { ceny[curr] = { price: remote.price[curr], vatRate: (remote.vatRate && remote.vatRate[curr]) ? remote.vatRate[curr] : 0 }; } }
                
                localItems[i]["Názov *"] = remote.name || "";
                localItems[i]["Popis"] = remote.description || "";
                localItems[i]["Merná jednotka"] = remote.unit || "ks";
                localItems[i]["Množstvo na sklade"] = remote.stock || 0;
                localItems[i]["Minimálna zásoba"] = remote.minStock || 0;
                localItems[i]["Ceny"] = ceny;
                pulled++;
            }
            delete remoteMap[code]; 
        } else {
            // Chýba vo Fakturuj.si -> Vytvoriť
            let priceObj = {}, vatObj = {};
            if (localItem["Ceny"]) {
                for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
            }
            const payloadPost = {
                companyIds: [apiConfig.fakturujCompanyId], name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"],
                description: localItem["Popis"] || "", type: "PRODUCT", stock: localItem["Množstvo na sklade"] || 0, minStock: localItem["Minimálna zásoba"] || 0,
                price: priceObj, vatRate: vatObj
            };
            try { 
                await axios.post(`${baseUrl}/warehouse-items`, payloadPost, { headers }); 
                created++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(`Create ${code}: ${e.message}`); }
            await sleep(700);
        }
    }

    // Čo zostalo v remoteMap, chýba lokálne -> Stiahnuť
    for (const rCode in remoteMap) {
        const r = remoteMap[rCode];
        let ceny = {};
        if (r.price) { for (let curr in r.price) { ceny[curr] = { price: r.price[curr], vatRate: (r.vatRate && r.vatRate[curr]) ? r.vatRate[curr] : 0 }; } }
        localItems.push({
            "_id": Date.now().toString() + Math.floor(Math.random()*1000),
            "Kód": r.code || "", "Názov *": r.name || "", "Popis": r.description || "",
            "Merná jednotka": r.unit || "ks", "Množstvo na sklade": r.stock || 0, "Minimálna zásoba": r.minStock || 0, "Ceny": ceny,
            localChanged: false
        });
        pulled++;
    }

    await appDataStore.replaceCatalogItems(companyId, localItems);
    let msg = `Synchronizácia hotová.\nOdoslané do Fakturuj.si: ${created + updated}\nStiahnuté z Fakturuj.si: ${pulled}.`;
    if (errors.length > 0) msg += `\nChyby: ${errors.slice(0, 3).join(", ")}`;
    res.json({ success: true, message: msg });

  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 2. STIAHNUŤ Z FAKTURUJ.SI (Prepíše lokálny JSON)
app.post("/api/sync/items/pull", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.body?.companyId);
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}` };
    const baseUrl = apiConfig.url.replace(/\/$/, "");
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    const localItems = remoteItems.map(r => {
        let ceny = {};
        if (r.price) { for (let curr in r.price) { ceny[curr] = { price: r.price[curr], vatRate: (r.vatRate && r.vatRate[curr]) ? r.vatRate[curr] : 0 }; } }
        return {
            "_id": Date.now().toString() + Math.floor(Math.random()*10000),
            "Kód": r.code || "", "Názov *": r.name || "", "Popis": r.description || "",
            "Merná jednotka": r.unit || "ks", "Množstvo na sklade": r.stock || 0, "Minimálna zásoba": r.minStock || 0, "Ceny": ceny,
            localChanged: false
        };
    });

    await appDataStore.replaceCatalogItems(companyId, localItems);
    res.json({ success: true, message: `Úspešne stiahnutých ${localItems.length} položiek. Lokálna databáza bola prepísaná.` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 3. ODOSLAŤ NA FAKTURUJ.SI (Vytvorí/Aktualizuje všetko z JSONu)
app.post("/api/sync/items/push", async (req, res) => {
  try {
    const companyId = requireCompanyId(req.body?.companyId);
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localItems = await appDataStore.getCatalogItems(companyId);
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    let remoteMap = {};
    remoteItems.forEach(r => { if (r.code) remoteMap[r.code] = r; });
    let created = 0, updated = 0, errors = [];

    for (let i = 0; i < localItems.length; i++) {
        const localItem = localItems[i];
        const code = String(localItem["Kód"] || "").trim();
        if (!code) continue;

        let priceObj = {}, vatObj = {};
        if (localItem["Ceny"]) {
            for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
        }

        const remote = remoteMap[code];
        if (remote) {
            const payloadPatch = { name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", price: priceObj, vatRate: vatObj };
            try { 
                await axios.patch(`${baseUrl}/warehouse-items/${remote._id || remote.id}`, payloadPatch, { headers }); 
                updated++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(e.message); }
        } else {
            const payloadPost = { companyIds: [apiConfig.fakturujCompanyId], name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", type: "PRODUCT", stock: localItem["Množstvo na sklade"] || 0, minStock: localItem["Minimálna zásoba"] || 0, price: priceObj, vatRate: vatObj };
            try { 
                await axios.post(`${baseUrl}/warehouse-items`, payloadPost, { headers }); 
                created++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(e.message); }
        }
        await sleep(700);
    }

    await appDataStore.replaceCatalogItems(companyId, localItems);
    let msg = `Odoslané na Fakturuj.si. Vytvorené: ${created}, Aktualizované: ${updated}.`;
    if (errors.length > 0) msg += `\nChyby: ${errors.slice(0, 3).join(", ")}`;
    res.json({ success: true, message: msg });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// --- ODOSLANIE DO FAKTURUJ.SI ---

app.post("/api/push-to-fakturuj/:id", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) {
      return res.status(404).json({ error: "Dokument sa nenašiel." });
    }
    const doc = databaseDocument
      || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const cSet = runtimeSettings.perCompany?.[doc.companyId] || {};
    
    if (cSet.testMode !== false) return res.status(400).json({ error: "Ste v testovacom režime. Odoslanie je zablokované." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    const dType = doc.docType
      || (String(doc.number || "").includes("DDP") ? "DDP"
        : String(doc.number || "").includes("DP") ? "DP"
          : String(doc.number || "").includes("PP") ? "PP"
          : String(doc.number || "").includes("ZP") ? "ZP"
            : "CP");
    const sequenceType = dType === "FA" || dType === "VF" ? "PP" : dType;
    if (dType === "CP" && String(doc.number || "").startsWith("CP-DRAFT-")) {
      return res.status(409).json({
        error: "Cenová ponuka ešte nemá poradové číslo. Otvorte ju a uložte; systém jej pridelí jedinečné číslo a potom ju môžete synchronizovať.",
      });
    }
    if (!doc.remoteId && ["CP", "ZP", "PP", "DP"].includes(sequenceType)) {
      const issueDate = String(doc.issueDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const companySettings = runtimeSettings.perCompany?.[String(doc.companyId)] || {};
      const accountingYear = normalizeAccountingYear(doc.accountingYear, issueDate.slice(0, 4));
      const numbering = createNumberingSequence(
        sequenceType,
        issueDate,
        { ...companySettings, accountingYear },
      );
      const remoteSequence = await getRemoteNextDocumentNumber(sequenceType, apiConfig, numbering);
      assertDocumentNumberMatchesRemoteNext(sequenceType, doc.number, remoteSequence);
    }
    if (dType === "CP" && LOCKED_QUOTATION_STATES.has(String(doc.remoteStatus || "").toUpperCase())) {
      return res.status(409).json({
        error: "Cenová ponuka je schválená alebo už fakturovaná; jej zmeny nemožno odoslať.",
      });
    }
    const isAdvanceInvoiceUpdate = dType === "ZP" && Boolean(doc.remoteId);
    const hasPendingAdvanceInvoiceChanges = doc.remoteChangesPending === true
      || doc.remoteChangesPending === "true";
    if (isAdvanceInvoiceUpdate) {
      if (!isAdminRequest(req)) {
        return res.status(403).json({ error: "Aktualizovať zálohovú faktúru môže iba Administrátor." });
      }
      if (String(doc.remoteStatus || "").toUpperCase() !== "CREATED"
        || !hasPendingAdvanceInvoiceChanges) {
        return res.status(409).json({
          error: "Zálohovú faktúru možno aktualizovať až po vrátení do stavu „Vytvorená“.",
        });
      }
    }
    if ((databaseDocument?.remoteId && dType !== "CP" && !isAdvanceInvoiceUpdate)
      || (dType === "DP" && doc.remoteId)) {
      return res.status(409).json({ error: "Dokument už bol vytvorený vo Fakturuj.si." });
    }
    if (dType === "DDP") {
      return res.status(409).json({
        error: "Synchronizácia DDP je pozastavená: Fakturuj.si API nevracia číslo ani UBL daňového dokladu k prijatej platbe.",
      });
    }
    if (!["CP", "ZP", "PP", "DP"].includes(sequenceType)) {
      return res.status(409).json({
        error: `Synchronizácia dokladu typu ${dType} zatiaľ nie je podporovaná. Doklad nebol odoslaný.`,
      });
    }

    let creditNoteSource = null;
    if (dType === "DP") {
      const parentDocumentId = String(doc.parentDocument || "");
      creditNoteSource = readLocalXmlDocument(parentDocumentId);
      if (!creditNoteSource
        || String(creditNoteSource.docType || "").toUpperCase() !== "PP"
        || String(creditNoteSource.companyId) !== String(doc.companyId)
        || String(creditNoteSource.clientId) !== String(doc.clientId)
        || String(parentDocumentId) !== `${creditNoteSource.companyId}_${creditNoteSource.number}`) {
        return res.status(409).json({
          error: "Dobropis nie je správne naviazaný na pôvodnú lokálnu vyúčtovaciu faktúru.",
        });
      }
      if (String(creditNoteSource.remoteStatus || "").toUpperCase() === "CANCELED") {
        return res.status(409).json({ error: "K stornovanej faktúre nemožno vytvoriť dobropis." });
      }
      if (!/^[0-9a-f]{24}$/i.test(String(creditNoteSource.remoteId || ""))) {
        return res.status(409).json({
          error: "Najskôr synchronizujte pôvodnú faktúru s Fakturuj.si; až potom možno vytvoriť dobropis.",
        });
      }
    }

    let remoteClientId = null;
    if (dType !== "DP" && (!doc.remoteId || (dType !== "CP" && !isAdvanceInvoiceUpdate))) {
      const localClients = await appDataStore.getClients();
      const localClient = localClients.find(c => String(c.id) === String(doc.clientId));
      if (!localClient) return res.status(400).json({ error: "Klient sa nenašiel v lokálnej databáze." });
      const remoteIdObj = localClient.fakturujIds ? (localClient.fakturujIds[doc.companyId] || localClient.fakturujIds) : null;
      remoteClientId = remoteIdObj ? remoteIdObj.client : null;
      if (!remoteClientId) return res.status(400).json({ error: "Tento klient nie je zosynchronizovaný s Fakturuj.si pre túto firmu. Najprv prejdite do sekcie 'Klienti / Dodávatelia' a spustite synchronizáciu." });
    }

    let items = doc.items?.item || [];
    if (!Array.isArray(items)) items = [items];
    const apiItems = items.map(item => ({
      name: item.description || "Položka",
      quantity: parseFloat(item.quantity) || 1,
      unit: item.unit || "ks",
      price: parseFloat(item.price) || 0,
      vatRate: parseFloat(item.vat) || 0,
      discount: parseFloat(item.discount) || 0,
    }));

    const parseDate = (str) => str ? new Date(str).getTime() : Date.now();
    if (isAdvanceInvoiceUpdate) {
      const localPayments = await documentStore.getAdvancePaymentSummary(doc.companyId, doc.number);
      if (localPayments.paymentCount > 0 || localPayments.paidTotal > 0) {
        return res.status(409).json({
          error: "Zálohovú faktúru s prijatou úhradou nemožno aktualizovať.",
        });
      }
      const remoteInvoice = await fetchRemoteAdvanceInvoice(doc, apiConfig);
      if (hasAdvanceInvoicePayments(remoteInvoice)) {
        return res.status(409).json({
          error: "Fakturuj.si eviduje prijatú platbu. Zálohovú faktúru nemožno aktualizovať.",
        });
      }
      if (String(remoteInvoice.state || "").toUpperCase() !== "CREATED") {
        return res.status(409).json({
          error: "Stav zálohovej faktúry vo Fakturuj.si sa zmenil. Obnovte doklad a skúste znova.",
        });
      }
      const sumToPay = parseDocumentAmount(
        documentStore.getAdvanceInvoiceTotal(doc),
      );
      if (sumToPay <= 0) {
        return res.status(400).json({ error: "Zálohová faktúra musí mať kladnú sumu na úhradu." });
      }
      await axios.patch(
        `${baseUrl}/advance-invoices/${encodeURIComponent(doc.remoteId)}`,
        {
          currency: "EUR",
          items: apiItems,
          sumToPay,
          issueDate: parseDate(doc.issueDate),
          dueDate: parseDate(doc.validUntil),
          deliveryDate: parseDate(doc.deliveryDate || doc.issueDate),
          note: buildFakturujDocumentNote(doc),
        },
        { headers },
      );
      doc.remoteChangesPending = false;
      if (databaseDocument) {
        await documentStore.updateRemoteInfo(req.params.id, doc.remoteId, doc.remoteNumber);
      } else {
        fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
      }
      scheduleDocumentArchive(doc, apiConfig);
      return res.json({
        success: true,
        updated: true,
        message: "Aktualizované údaje zálohovej faktúry boli odoslané do Fakturuj.si. Číslo dokladu zostalo nezmenené.",
      });
    }

    if (dType === "CP" && doc.remoteId) {
      const hasPendingRemoteChanges = doc.remoteChangesPending === true
        || doc.remoteChangesPending === "true";
      if (!hasPendingRemoteChanges) {
        return res.status(409).json({ error: "Cenová ponuka nemá uložené zmeny na odoslanie." });
      }

      const updatePayload = {
        currency: "EUR",
        items: apiItems,
        issueDate: parseDate(doc.issueDate),
        dueDate: parseDate(doc.validUntil),
        note: buildFakturujDocumentNote(doc),
      };
      await axios.patch(
        `${baseUrl}/quotations/${encodeURIComponent(doc.remoteId)}`,
        updatePayload,
        { headers },
      );

      doc.remoteChangesPending = false;
      if (databaseDocument) {
        await documentStore.updateRemoteInfo(req.params.id, doc.remoteId, doc.remoteNumber);
      } else {
        fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
      }
      scheduleDocumentArchive(doc, apiConfig);
      return res.json({
        success: true,
        updated: true,
        message: "Uložené zmeny cenovej ponuky boli odoslané do Fakturuj.si.",
      });
    }

    let payload = {
      companyId: apiConfig.fakturujCompanyId, currency: "EUR", paymentMethod: "BANK_TRANSFER", items: apiItems,
      issueDate: parseDate(doc.issueDate), dueDate: parseDate(doc.validUntil), deliveryDate: parseDate(doc.deliveryDate || doc.issueDate),
      note: buildFakturujDocumentNote(doc), clientId: remoteClientId
    };
    
    let endpoint = "/invoices";
    if (dType === "CP") {
        endpoint = "/quotations";
        payload.quotationNumber = doc.number;
    } else if (dType === "ZP") {
        endpoint = "/advance-invoices";
        payload.advanceInvoiceNumber = doc.number;
        
        // NOVÉ: Výpočet sumToPay pre zálohovú faktúru
        let sumToPay = 0;
        if (doc.summary && doc.summary.grandTotal) {
            let val = doc.summary.grandTotal;
            if (typeof val === "object") val = val["#text"] || 0;
            // Vyčistíme string od "€" a medzier a prevedieme na číslo
            sumToPay = parseFloat(String(val).replace(/[^\d.,-]/g, "").replace(",", ".")) || 0;
        }
        payload.sumToPay = sumToPay;
    } else {
        payload.invoiceNumber = doc.number;
    }
    if (dType === "DP") {
      endpoint = "/credit-notes";
      try {
        payload = buildFakturujCreditNotePayload({
          document: doc,
          sourceInvoiceId: creditNoteSource.remoteId,
          items: apiItems,
          note: buildFakturujDocumentNote(doc),
        });
      } catch (error) {
        if (error instanceof RangeError) return res.status(400).json({ error: error.message });
        throw error;
      }
    }
    if (["PP", "VF", "DP"].includes(dType)) {
      payload.peppolHoldAutoSend = true;
    }

    const requestHeaders = databaseDocument || dType === "DP"
      ? {
          ...headers,
          "Idempotency-Key": buildFakturujDocumentCreateIdempotencyKey({
            documentId: databaseDocument?.id || req.params.id,
            localCompanyId: doc.companyId,
            remoteCompanyId: apiConfig.fakturujCompanyId,
            endpoint,
            payload,
          }),
        }
      : headers;
    const response = await axios.post(`${baseUrl}${endpoint}`, payload, { headers: requestHeaders });
    const data = response.data;
    if (dType === "DP" && (!/^[0-9a-f]{24}$/i.test(String(data?.id || ""))
      || !String(data?.number || ""))) {
      return res.status(502).json({
        error: "Fakturuj.si nevytvoril dobropis s platným ID a číslom; skontrolujte doklad vo Fakturuj.si pred opakovaním.",
      });
    }
    const returnedNumberMismatch = String(data.number || "") !== String(doc.number || "");
    
    let msg = `Dokument bol úspešne odoslaný do Fakturuj.si!\nČíslo dokladu: ${data.number}\nOdkaz: ${data.url}`;

    doc.remoteId = data.id;
    doc.remoteNumber = data.number;
    doc.remoteChangesPending = false;
    if (dType === "CP") doc.remoteStatus = "CREATED";
    if (databaseDocument) {
      await documentStore.updateRemoteInfo(req.params.id, data.id, data.number);
      if (dType === "CP") await documentStore.updateRemoteStatus(req.params.id, "CREATED");
    } else {
      fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
    }
    if (["PP", "VF", "DP"].includes(dType)) {
      doc.peppolStatus = "held";
      if (databaseDocument) {
        await documentStore.setPeppolDelivery(req.params.id, { peppolStatus: "held" });
      } else {
        fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
      }
    }

    if (returnedNumberMismatch) {
      scheduleDocumentArchive(doc, apiConfig);
      return res.status(409).json({
        error: `Fakturuj.si vytvoril doklad s číslom ${data.number || "bez čísla"} namiesto požadovaného ${doc.number}. Vzdialený doklad bol prepojený s lokálnym záznamom, aby sa pri opakovaní nevytvoril ďalší. Je potrebný manuálny zásah.`,
      });
    }

        if (req.body.sendToCustomer) {
        try {
            // Zoberieme SMTP z nastavení danej firmy
            const smtpSettings = getSmtpSettings(
              cSet,
              isAccountantSender(req.body.sendFromAccountant),
              decryptText,
            );
            if (!smtpSettings) {
                throw new Error(isAccountantSender(req.body.sendFromAccountant)
                  ? "SMTP konto účtovníka nie je kompletne nakonfigurované v Nastaveniach firmy."
                  : "SMTP server nie je nakonfigurovaný v Nastaveniach pre túto firmu.");
            }
            const { host: smtpHost, port: smtpPort, user: smtpUser, pass: smtpPass, from: smtpFrom } = smtpSettings;

            let pdfBuffer;
            try {
                // Vygenerujeme PDF z nášho systému pomocou headless prehliadača
                const browser = await puppeteer.launch({ headless: "new" });
                const page = await browser.newPage();
                
                // Prenesieme prihlasovaciu session do Puppeteeru, aby videl dokument
                if (req.headers.cookie) {
                    const cookies = req.headers.cookie.split(';').map(c => {
                        const [name, ...rest] = c.trim().split('=');
                        return { name, value: rest.join('='), domain: 'localhost', path: '/' };
                    });
                    await page.setCookie(...cookies);
                }

                const pdfUrl = `http://localhost:${PORT}/quotation.html?id=${encodeURIComponent(req.params.id)}&generate_pdf=true`;
                await page.goto(pdfUrl, { waitUntil: 'networkidle0' });
                
                // NOVÉ: Zapneme tlačový režim a donútime stránku vygenerovať HTML
                await page.emulateMediaType('print');
                await page.evaluate(() => { if (typeof preparePrint === 'function') preparePrint(false); });
                
                // Čakáme na signál z prehliadača, že všetko je pripravené (max 15 sekúnd)
                await page.waitForFunction('window.isPdfReady === true', { timeout: 15000 });
                
                pdfBuffer = Buffer.from(await page.pdf({
                    format: 'A4',
                    printBackground: true,
                    margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' },
                }));
                await browser.close();
                documentArchive.archive({
                    document: doc,
                    artifact: "local-pdf",
                    extension: "pdf",
                    buffer: pdfBuffer,
                });
            } catch (pdfErr) {
                console.error("Chyba pri generovaní nášho PDF, sťahujem z Fakturuj.si:", pdfErr);
                // Fallback na pôvodné PDF z Fakturuj.si, ak by Puppeteer zlyhal
                const pdfResponse = await axios.get(`${baseUrl}${endpoint}/${data.id}/pdf`, { headers, responseType: 'arraybuffer' });
                pdfBuffer = Buffer.from(pdfResponse.data, 'binary');
            }
            let xmlBuffer = null;
            if (dType !== "CP") {
              try {
                  const xmlResponse = await axios.get(`${baseUrl}${endpoint}/${data.id}/ubl`, { headers });
                  xmlBuffer = Buffer.from(xmlResponse.data, 'utf8');
              } catch(e) { /* UBL nemusí byť dostupné pre všetky typy dokladov */ }
            }

            const transporter = nodemailer.createTransport({
                host: smtpHost, 
                port: parseInt(smtpPort),
                secure: parseInt(smtpPort) === 465, // true pre 465, false pre 587 a iné
                auth: { user: smtpUser, pass: smtpPass }
            });

            const clientEmail = localClient.email;
            if (!clientEmail) throw new Error("Klient nemá vyplnený e-mail.");

            const mailOptions = {
                from: `"${doc.companySnapshot?.name || 'Fakturka'}" <${smtpFrom}>`,
                to: clientEmail, 
                subject: `Dokument ${data.number} - ${doc.companySnapshot?.name}`,
                text: `Dobrý deň,\n\nv prílohe Vám zasielame dokument ${data.number}.\n\nS pozdravom,\n${doc.companySnapshot?.name}`,
                attachments: [{ filename: `${data.number}.pdf`, content: pdfBuffer }]
            };
            if (xmlBuffer) mailOptions.attachments.push({ filename: `${data.number}.xml`, content: xmlBuffer });

            await transporter.sendMail(mailOptions);
            msg += `\n\nDokument bol úspešne odoslaný zákazníkovi na e-mail (${clientEmail}).`;
        } catch (sendErr) { 
            msg += `\n\n(Nepodarilo sa odoslať e-mail: ${sendErr.message})`; 
        }
    }

    scheduleDocumentArchive(doc, apiConfig);
    msg += "\nArchivácia PDF a dostupných e-fakturačných dôkazov prebieha na pozadí.";
    res.json({ success: true, message: msg });

  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    const errMsg = err.response?.data ? JSON.stringify(err.response.data) : err.message;
    res.status(err.response ? 502 : 500).json({ error: `Chyba z Fakturuj.si: ${errMsg}` });
  }
});

app.post("/api/send-email/:id", upload.array('attachments'), async (req, res) => {
  try {
    const recipients = parseEmailRecipients(req.body.to);
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) {
      return res.status(404).json({ error: "Dokument sa nenašiel." });
    }

    const doc = databaseDocument
      || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    const docType = getRemoteDocumentType(doc);
    const companySettings = runtimeSettings.perCompany?.[String(doc.companyId)] || {};
    if (apiConfig && companySettings.testMode === false
      && !doc.remoteId && ["CP", "ZP", "PP", "VF", "DP"].includes(docType)) {
      return res.status(409).json({
        error: "Najskôr synchronizujte doklad s Fakturuj.si a až potom ho odošlite zákazníkovi.",
      });
    }
    const isXmlRetry = req.body.xmlRetry === "true";
    if (isXmlRetry && docType !== "PP") {
      return res.status(400).json({ error: "Opätovné odoslanie XML je dostupné iba pre PP." });
    }
    const xmlRequested = docType !== "CP" && (isXmlRetry
      || req.body.includeXml === "true"
      || (["PP", "VF", "DP"].includes(docType) && Boolean(apiConfig && doc.remoteId))
      || doc.xmlDeliveryStatus === "pending");
    const cSet = runtimeSettings.perCompany?.[doc.companyId] || {};
    const sendFromAccountant = isAccountantSender(req.body.sendFromAccountant);

    if (isXmlRetry && doc.xmlDeliveryStatus !== "pending") {
      return res.status(409).json({ error: "Pre tento doklad nie je evidované čakajúce XML na odoslanie." });
    }

    const smtpSettings = getSmtpSettings(cSet, sendFromAccountant, decryptText);
    if (!smtpSettings) {
        return res.status(400).json({
          error: sendFromAccountant
            ? "SMTP konto účtovníka nie je kompletne nakonfigurované v Nastaveniach firmy."
            : "SMTP server nie je nakonfigurovaný v Nastaveniach.",
        });
    }
    const { host: smtpHost, port: smtpPort, user: smtpUser, pass: smtpPass, from: smtpFrom } = smtpSettings;
    const requireInvoiceAttachments = !isXmlRetry
      && ["PP", "VF", "DP"].includes(docType)
      && Boolean(apiConfig && doc.remoteId);

    const transporter = nodemailer.createTransport({
        host: smtpHost, port: parseInt(smtpPort), secure: parseInt(smtpPort) === 465,
        auth: { user: smtpUser, pass: smtpPass }
    });

    // 1. Vygenerujeme naše PDF, len ak je zaškrtnuté
    let pdfBuffer;
    if (!isXmlRetry && (req.body.includePdf === 'true' || requireInvoiceAttachments)) {
        try {
            pdfBuffer = await renderDocumentPdf(req.params.id, doc.companyId, req.headers.cookie);
            documentArchive.archive({
                document: doc,
                artifact: "local-pdf",
                extension: "pdf",
                buffer: pdfBuffer,
            });
        } catch (pdfErr) {
            console.error("Chyba pri generovaní PDF:", pdfErr);
            return res.status(500).json({
              error: `PDF sa nepodarilo vygenerovať; e-mail nebol odoslaný. ${pdfErr.message}`,
            });
        }
    }

    // 2. Pripravíme prílohy
    const attachments = [];
    const warnings = [];
    const displayNumber = doc.displayNumber || doc.remoteNumber || doc.number;
    if (pdfBuffer) attachments.push({ filename: `${displayNumber}.pdf`, content: pdfBuffer });

    // DDP nemá samostatný endpoint na stiahnutie v API; priloží sa jeho lokálny UBL.
    let xmlAttached = false;
    if (xmlRequested && docType === "DDP") {
      attachments.push({
        filename: `${displayNumber}.xml`,
        content: Buffer.from(generatePaymentUbl(doc), "utf8"),
      });
      xmlAttached = true;
    } else if (xmlRequested) {
      if (apiConfig && doc.remoteId) {
        try {
          const remoteXml = await fetchRemoteUbl(doc, apiConfig);
          const suffix = remoteXml.source === "peppol" ? "Peppol-UBL" : "Fakturuj-XML";
          attachments.push({
            filename: `${displayNumber}-${suffix}.xml`,
            content: remoteXml.buffer,
          });
          xmlAttached = true;
        } catch (error) {
          const errorDetail = error.response?.status ? `HTTP ${error.response.status}` : error.message;
          if (error.response?.status !== 404) console.error("XML sa nepodarilo stiahnuť:", errorDetail);
          warnings.push(`XML zatiaľ nebolo odoslané (${errorDetail}); e-mail bol odoslaný bez XML.`);
        }
      } else {
        warnings.push("XML z Fakturuj.si nie je dostupné; e-mail bol odoslaný bez XML prílohy.");
      }
    }

    if (isXmlRetry && !xmlAttached) {
      return res.status(409).json({
        error: warnings[0] || "XML zatiaľ nie je dostupné. Skúste odoslanie neskôr.",
      });
    }
    if (requireInvoiceAttachments && (!pdfBuffer || !xmlAttached)) {
      return res.status(502).json({
        error: "Doklad sa nepodarilo pripraviť s PDF aj XML. E-mail ani Peppol neboli odoslané; skúste to neskôr.",
      });
    }

    // Pridáme vlastné prílohy od používateľa
    if (!isXmlRetry && req.files) {
        req.files.forEach(f => attachments.push({ filename: f.originalname, content: f.buffer }));
    }

    // 3. Odošleme e-mail
    const mailOptions = {
        from: `"${doc.companySnapshot?.name || 'Fakturka'}" <${smtpFrom}>`,
        to: recipients,
        subject: req.body.subject,
        text: req.body.body,
        attachments: attachments
    };

    await transporter.sendMail(mailOptions);
    
    const sentAt = new Date().toISOString();
    const delivery = {
      emailSentAt: doc.emailSentAt || sentAt,
      customerDeliveryMethod: "email",
    };
    if (docType === "CP") {
      delivery.xmlDeliveryStatus = null;
      delivery.xmlDeliveryRecipient = null;
      delivery.xmlSentAt = null;
    }
    if (xmlRequested) {
      delivery.xmlDeliveryStatus = xmlAttached ? "sent" : "pending";
      delivery.xmlDeliveryRecipient = recipients.join(", ");
      if (xmlAttached) delivery.xmlSentAt = sentAt;
    }
    // The local "Odoslaná zákazníkovi" status is not synchronized to Fakturuj.si.
    if (databaseDocument) {
      const updated = await documentStore.setEmailDelivery(req.params.id, delivery);
      if (!updated) throw new Error("E-mail bol odoslaný, ale jeho stav sa nepodarilo uložiť.");
    } else {
      Object.assign(doc, delivery);
      fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
    }

    let peppolDelivery = null;
    if (!isXmlRetry && ["PP", "VF", "DP"].includes(docType) && doc.remoteId) {
      if (cSet.noPeppolSend === true) {
        peppolDelivery = {
          status: "held",
          fsReport: null,
          statusReason: "admin_disabled",
        };
        warnings.push("E-mail bol odoslaný, ale odosielanie cez Peppol je pozastavené nastavením administrátora.");
      } else if (companySettings.testMode !== false) {
        peppolDelivery = {
          status: doc.peppolStatus || "not-configured",
          fsReport: null,
          statusReason: "test_mode",
        };
        warnings.push("E-mail bol odoslaný; Peppol sa nespustil, pretože firma je v testovacom režime.");
      } else if (!apiConfig) {
        peppolDelivery = {
          status: doc.peppolStatus || "not-configured",
          fsReport: null,
          statusReason: "api_not_configured",
        };
        warnings.push("E-mail bol odoslaný; Peppol sa nespustil, pretože pre firmu nie je dostupné API Fakturuj.si.");
      } else {
        try {
          peppolDelivery = await sendRemoteInvoiceToPeppol(doc, apiConfig);
          if (peppolDelivery.status === "not-configured") {
            warnings.push("E-mail bol odoslaný; firma zatiaľ nemá aktívne a overené odosielanie e-faktúr cez Fakturuj.si.");
          } else if (peppolDelivery.status === "undeliverable") {
            warnings.push("Prístupový bod prevzal e-faktúru, ale zákazníkovi ju cez Peppol nedoručil; overte jeho registráciu.");
          } else if (peppolDelivery.status === "rejected" || peppolDelivery.status === "failed") {
            warnings.push(`E-mail bol odoslaný, ale odoslanie e-faktúry cez Peppol má stav ${peppolDelivery.status}.`);
          }
          doc.peppolStatus = peppolDelivery.status;
        } catch (error) {
          const errorCode = error.response?.data?.[0]?.key || error.response?.status;
          peppolDelivery = {
            status: "unknown",
            fsReport: null,
            statusReason: errorCode ? String(errorCode) : "request_failed",
          };
          doc.peppolStatus = "unknown";
          console.error(`Peppol odoslanie dokladu ${doc.number} zlyhalo:`, error.message);
          warnings.push("E-mail bol odoslaný, ale výsledok Peppol sa nepodarilo potvrdiť; overte ho vo Fakturuj.si a neposielajte doklad znova.");
        }
      }

      if (peppolDelivery) {
        const fsReport = peppolDelivery.fsReport || {};
        const peppolMetadata = {
          peppolStatus: peppolDelivery.status,
          ...(fsReport.state ? { peppolFsReportState: fsReport.state } : {}),
          ...(fsReport.reason ? { peppolFsReportReason: fsReport.reason } : {}),
          ...(fsReport.c5ResponseCode ? { peppolFsReportCode: fsReport.c5ResponseCode } : {}),
          ...(peppolDelivery.statusReason
            ? { peppolStatusReason: peppolDelivery.statusReason }
            : {}),
          ...(peppolDelivery.sentAt ? { peppolSentAt: peppolDelivery.sentAt } : {}),
          ...(peppolDelivery.deliveredAt
            ? { peppolDeliveredAt: peppolDelivery.deliveredAt }
            : {}),
          ...(fsReport.reportedAt ? { peppolFsReportedAt: fsReport.reportedAt } : {}),
        };
        if (databaseDocument) {
          const updated = await documentStore.setPeppolDelivery(req.params.id, peppolMetadata);
          if (!updated) throw new Error("E-mail bol odoslaný, ale stav Peppol sa nepodarilo uložiť.");
        } else {
          Object.assign(doc, peppolMetadata);
          fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));
        }
        if (
          peppolDelivery.transmitted
          || ["pending", "sent", "delivered", "undeliverable"].includes(peppolDelivery.status)
        ) {
          scheduleDocumentArchive(doc, apiConfig);
        }
      }
    }

    res.json({
      success: true,
      warnings,
      xmlDeliveryStatus: docType === "CP"
        ? null
        : delivery.xmlDeliveryStatus || doc.xmlDeliveryStatus || null,
      peppolStatus: peppolDelivery?.status || doc.peppolStatus || null,
      peppolFsReportState: peppolDelivery?.fsReport?.state || doc.peppolFsReportState || null,
      peppolFsReportReason: peppolDelivery?.fsReport?.reason || doc.peppolFsReportReason || null,
      peppolStatusReason: peppolDelivery?.statusReason || doc.peppolStatusReason || null,
    });
  } catch (err) {
    const authenticationFailed = err.code === "EAUTH" || Number(err.responseCode) === 535;
    const error = authenticationFailed
      ? `SMTP server odmietol prihlásenie. Overte používateľské meno, heslo alebo App Password a či má účet povolené SMTP AUTH. (${err.message})`
      : err.message;
    res.status(err instanceof EmailRecipientError ? 400 : authenticationFailed ? 502 : 500)
      .json({ error });
  }
});
app.get("/api/documents/:id/ubl", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) return res.status(404).send("Dokument sa nenašiel.");

    const doc = databaseDocument
      || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    if (doc.docType === "DDP") {
      const xml = generatePaymentUbl(doc);
      res.setHeader("Content-Disposition", `attachment; filename="${(doc.displayNumber || doc.number).replace(/[\\/"\r\n]/g, "-")}-Local-UBL.xml"`);
      res.setHeader("X-UBL-Source", "local");
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      return res.send(xml);
    }

    const apiConfig = getApiConfig(doc.companyId);
    if (!apiConfig) return res.status(400).send("Pre túto firmu nie je nastavené API.");
    if (!doc.remoteId) return res.status(400).send("Dokument ešte nebol odoslaný do Fakturuj.si.");

    const remoteXml = await fetchRemoteUbl(doc, apiConfig);
    documentArchive.archive({
      document: doc,
      artifact: remoteXml.artifact,
      extension: "xml",
      buffer: remoteXml.buffer,
    });
    const sourceSuffix = remoteXml.source === "peppol" ? "Peppol-UBL" : "Fakturuj-XML";
    const displayNumber = String(doc.displayNumber || doc.remoteNumber || doc.number).replace(/[\\/"\r\n]/g, "-");
    res.setHeader("Content-Disposition", `attachment; filename="${displayNumber}-${sourceSuffix}.xml"`);
    res.setHeader("X-Document-XML-Source", remoteXml.source);
    res.setHeader("X-UBL-Source", remoteXml.source);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.send(remoteXml.buffer);
  } catch (err) {
    const status = err.response?.status === 404 ? 404 : err.response ? 502 : 500;
    res.status(status).send("Chyba pri sťahovaní XML z Fakturuj.si: " + err.message);
  }
});

app.get("/api/documents/:id/pdf", async (req, res) => {
  try {
    const databaseDocument = await documentStore.getByRouteId(req.params.id);
    const filePath = databaseDocument ? null : getFilePath(req.params.id);
    if (!databaseDocument && !filePath) return res.status(404).send("Dokument sa nenašiel.");
    const doc = databaseDocument
      || new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    
    const pdfBuffer = await renderDocumentPdf(req.params.id, doc.companyId, req.headers.cookie);
    documentArchive.archive({
      document: doc,
      artifact: "local-pdf",
      extension: "pdf",
      buffer: pdfBuffer,
    });

    const fileName = String(doc.displayNumber || doc.number).replace(/[\\/"\r\n]/g, "-");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}.pdf"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).send("Chyba pri generovaní PDF: " + err.message);
  }
});

async function startServer() {
  try {
    await appDataStore.migrateLegacyData(dataDir, defaultSettings);
    await documentStore.migrateLegacyDocumentData();
    await expenseStore.ensureSchema();
    await helpStore.ensureSchema();
    runtimeSettings = await appDataStore.getSettings(defaultSettings);
    await reconcileCompanyNumberCounters();
    let settingsChanged = removeLegacyMainUserSettings(runtimeSettings);
    for (const companySettings of Object.values(runtimeSettings.perCompany || {})) {
      for (const passwordField of ["smtpPass", "accountantSmtpPass", "imapPass"]) {
        if (companySettings[passwordField] && companySettings[passwordField] !== "********"
          && !isEncryptedText(companySettings[passwordField])) {
          companySettings[passwordField] = encryptText(companySettings[passwordField]);
          settingsChanged = true;
        }
      }
    }
    if (settingsChanged) await appDataStore.saveSettings(runtimeSettings);
  } catch (error) {
    console.error(`Inicializácia databázy zlyhala: ${error.message}`);
    throw error;
  }

  app.listen(PORT, () => {
    console.log(`Server beží na http://localhost:${PORT}`);
    const initialSweep = setTimeout(() => {
      void retryPendingDocumentArchives();
    }, 30000);
    initialSweep.unref();
    const retryInterval = setInterval(() => {
      void retryPendingDocumentArchives();
    }, 6 * 60 * 60 * 1000);
    retryInterval.unref();
  });
}

startServer().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});