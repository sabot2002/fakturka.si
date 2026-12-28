const axios = require("axios");
const { buildFakturujPeppolSendIdempotencyKey } = require("./fakturujIdempotency");

function getRemoteDocumentType(document) {
  return String(document.docType || "").toUpperCase()
    || ["DDP", "DP", "ZP", "CP", "VF", "FA"].find((type) => String(document.number || "").includes(type))
    || "PP";
}

function getRemoteCollection(document) {
  const type = getRemoteDocumentType(document);
  return {
    CP: "quotations",
    ZP: "advance-invoices",
    PP: "invoices",
    FA: "invoices",
    VF: "invoices",
    DP: "credit-notes",
  }[type] || null;
}

async function checkRemoteDocument(document, apiConfig, request = (...args) => axios.get(...args)) {
  const collection = getRemoteCollection(document);
  if (!collection || !document.remoteId) {
    return { status: collection ? "not_linked" : "unsupported" };
  }

  const documentUrl = `${apiConfig.url.replace(/\/$/, "")}/${collection}/${encodeURIComponent(document.remoteId)}`;
  try {
    await request(documentUrl, {
      headers: { Authorization: `Bearer ${apiConfig.key}` },
      timeout: 20000,
    });
    return { status: "exists" };
  } catch (error) {
    if (error.response?.status === 404) return { status: "missing" };
    return {
      status: "error",
      error: error.response?.status
        ? `HTTP ${error.response.status}`
        : "Sieťová chyba alebo vypršal čas požiadavky",
    };
  }
}

async function checkRemoteDocuments(documents, apiConfig, request) {
  const results = new Array(documents.length);
  let nextIndex = 0;
  const workerCount = Math.min(4, documents.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < documents.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await checkRemoteDocument(documents[index], apiConfig, request);
    }
  }));
  return results;
}

async function fetchRemoteUbl(document, apiConfig, request = (...args) => axios.get(...args)) {
  const collection = getRemoteCollection(document);
  if (!collection || !document.remoteId) {
    throw new Error("Pre doklad nie je dostupný UBL z Fakturuj.si.");
  }

  const documentUrl = `${apiConfig.url.replace(/\/$/, "")}/${collection}/${encodeURIComponent(document.remoteId)}`;
  const config = {
    headers: { Authorization: `Bearer ${apiConfig.key}` },
    responseType: "arraybuffer",
    timeout: 30000,
  };

  try {
    const response = await request(`${documentUrl}/peppol/xml`, config);
    return {
      buffer: Buffer.from(response.data),
      source: "peppol",
      artifact: "peppol-ubl",
    };
  } catch (error) {
    if (error.response?.status !== 404) throw error;

    const response = await request(`${documentUrl}/ubl`, config);
    return {
      buffer: Buffer.from(response.data),
      source: "fakturuj-xml",
      artifact: "fakturuj-xml",
    };
  }
}

async function sendRemoteInvoiceToPeppol(document, apiConfig, request = axios) {
  const documentType = getRemoteDocumentType(document);
  const collection = getRemoteCollection(document);
  const isInvoice = ["PP", "FA", "VF"].includes(documentType) && collection === "invoices";
  const isCreditNote = documentType === "DP" && collection === "credit-notes";
  if (!isInvoice && !isCreditNote) {
    throw new Error("Cez Peppol možno odoslať iba synchronizovanú faktúru alebo dobropis.");
  }
  if (!document.remoteId || !apiConfig.fakturujCompanyId) {
    throw new Error("Pre odoslanie cez Peppol chýba synchronizovaný doklad alebo firma Fakturuj.si.");
  }

  const baseUrl = apiConfig.url.replace(/\/$/, "");
  const documentUrl = `${baseUrl}/${collection}/${encodeURIComponent(document.remoteId)}`;
  const config = {
    headers: { Authorization: `Bearer ${apiConfig.key}` },
    timeout: 30000,
  };
  const currentResponse = await request.get(`${documentUrl}/peppol`, config);
  const current = currentResponse.data?.data || {};
  const currentPeppol = current.peppol;
  if (currentPeppol?.status) {
    return {
      status: currentPeppol.status,
      fsReport: currentPeppol.fsReport || null,
      statusReason: currentPeppol.statusReason || null,
      sentAt: currentPeppol.sentAt || null,
      deliveredAt: currentPeppol.deliveredAt || null,
      transmitted: current.transmitted === true,
      alreadyProcessed: true,
    };
  }
  if (current.transmitted === true) {
    return {
      status: "unknown",
      fsReport: null,
      statusReason: null,
      transmitted: true,
      alreadyProcessed: true,
    };
  }

  const companyResponse = await request.get(`${baseUrl}/e-invoice/status`, {
    ...config,
    params: { companyId: apiConfig.fakturujCompanyId },
  });
  const company = companyResponse.data?.data;
  if (!company) {
    throw new Error("Fakturuj.si nevrátil stav e-faktúry firmy.");
  }
  const sendingPaused = company.sendingPausedAt !== null
    && company.sendingPausedAt !== undefined;
  if (
    company.enabled !== true
    || company.registered !== true
    || company.status !== "active"
    || company.sendingVerified !== true
    || company.sendingEnabled !== true
    || sendingPaused
  ) {
    return {
      status: "not-configured",
      fsReport: null,
      statusReason: "company_not_ready",
      transmitted: false,
      alreadyProcessed: false,
    };
  }

  const response = await request.post(`${documentUrl}/peppol`, null, {
    ...config,
    headers: {
      ...config.headers,
      "Idempotency-Key": buildFakturujPeppolSendIdempotencyKey({
        documentId: document.id || document.number || document.remoteId,
        remoteCompanyId: apiConfig.fakturujCompanyId,
        remoteDocumentId: document.remoteId,
      }),
    },
  });
  const result = response.data || {};
  const peppol = result.peppol || result.data?.peppol || {};
  return {
    status: result.status || peppol.status || "unknown",
    fsReport: peppol.fsReport || null,
    statusReason: peppol.statusReason || null,
    sentAt: peppol.sentAt || null,
    deliveredAt: peppol.deliveredAt || null,
    transmitted: result.transmitted === true,
    alreadyProcessed: false,
  };
}

module.exports = {
  checkRemoteDocument,
  checkRemoteDocuments,
  fetchRemoteUbl,
  getRemoteCollection,
  getRemoteDocumentType,
  sendRemoteInvoiceToPeppol,
};
