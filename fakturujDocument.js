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

module.exports = { fetchRemoteUbl, getRemoteCollection, getRemoteDocumentType };
