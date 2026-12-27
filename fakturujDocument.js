const axios = require("axios");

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

module.exports = {
  checkRemoteDocument,
  checkRemoteDocuments,
  fetchRemoteUbl,
  getRemoteCollection,
  getRemoteDocumentType,
};
