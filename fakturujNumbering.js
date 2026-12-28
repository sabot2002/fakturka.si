const axios = require("axios");

const REMOTE_NUMBERING_TYPES = {
  CP: {
    collection: "quotations",
    numberField: "quotationNumber",
    seriesType: "quotation-index",
  },
  ZP: {
    collection: "advance-invoices",
    numberField: "advanceInvoiceNumber",
    seriesType: "advance-invoice-index",
  },
  PP: {
    collection: "invoices",
    numberField: "invoiceNumber",
    seriesType: "invoice-index",
  },
  VF: {
    collection: "invoices",
    numberField: "invoiceNumber",
    seriesType: "invoice-index",
  },
  DP: {
    collection: "credit-notes",
    numberField: "creditNoteNumber",
    seriesType: "credit-note-index",
  },
};

function numberingError(message, statusCode = 409) {
  return Object.assign(new Error(message), { statusCode });
}

function isYearBasedSeries(series) {
  if (series.documentNumberFormat !== "CUSTOM") {
    return String(series.documentNumberFormat || "").includes("YEAR");
  }
  return /Y{2,4}/i.test(String(series.customNumberPattern || ""));
}

function assertDocumentNumberMatchesRemoteNext(documentType, documentNumber, remoteSequence) {
  const type = String(documentType || "").toUpperCase();
  if (String(documentNumber || "") !== remoteSequence.nextNumber) {
    const sequenceStatus = remoteSequence.lastNumber
      ? `Vo Fakturuj.si je posledný doklad ${remoteSequence.lastNumber} a nasleduje ${remoteSequence.nextNumber}`
      : `Vo Fakturuj.si zatiaľ v tomto ročnom období nie je doklad; prvé číslo je ${remoteSequence.nextNumber}`;
    throw numberingError(
      `Číslovanie typu ${type} sa nezhoduje. ${sequenceStatus}, ale lokálny doklad má číslo ${documentNumber || "bez čísla"}. Synchronizácia bola zablokovaná. Manuálne zosúlaďte číslovanie vo Fakturuj.si alebo opravte lokálny doklad.`,
    );
  }
  return true;
}

async function fetchAllPages(url, params, apiConfig, request) {
  const results = [];
  let offset = 0;
  let totalCount = null;
  do {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${apiConfig.key}` },
      params: { ...params, limit: 100, offset },
      timeout: 30000,
    });
    const body = response?.data;
    if (!Array.isArray(body?.data) || !Number.isInteger(body.totalCount)) {
      throw numberingError("Fakturuj.si vrátil neplatný zoznam dokladov.", 502);
    }
    results.push(...body.data);
    totalCount = body.totalCount;
    if (offset >= totalCount) break;
    if (body.data.length === 0) {
      throw numberingError("Fakturuj.si vrátil neúplný zoznam dokladov.", 502);
    }
    offset += body.data.length;
  } while (offset < totalCount);
  return results;
}

async function mapWithConcurrency(values, concurrency, callback) {
  const results = new Array(values.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await callback(values[index]);
    }
  }));
  return results;
}

async function getRemoteNextDocumentNumber(
  documentType,
  apiConfig,
  numbering,
  request = (...args) => axios.get(...args),
) {
  const type = String(documentType || "").toUpperCase();
  const config = REMOTE_NUMBERING_TYPES[type];
  if (!config) {
    throw numberingError(`Kontrola číslovania typu ${type || "neznámeho"} nie je podporovaná.`);
  }
  if (!apiConfig?.url || !apiConfig?.key || !apiConfig?.fakturujCompanyId) {
    throw numberingError("Pre firmu nie je nakonfigurované API Fakturuj.si.", 400);
  }

  const baseUrl = apiConfig.url.replace(/\/$/, "");
  const remoteCompanyId = String(apiConfig.fakturujCompanyId);
  const seriesResponse = await request(`${baseUrl}/numbering-series`, {
    headers: { Authorization: `Bearer ${apiConfig.key}` },
    params: { companyId: remoteCompanyId },
    timeout: 30000,
  });
  const series = seriesResponse?.data?.data;
  if (!Array.isArray(series)) {
    throw numberingError("Fakturuj.si vrátil neplatné číselné rady.", 502);
  }
  const typeSeries = series.filter((entry) => entry.documentType === config.seriesType);
  const defaultSeries = typeSeries.filter((entry) => entry.isDefault === true);
  if (defaultSeries.length !== 1) {
    throw numberingError(
      "Predvolený číselný rad vo Fakturuj.si nemožno jednoznačne určiť. Skontrolujte nastavenie radov.",
    );
  }
  const defaultPattern = defaultSeries[0];
  if (String(defaultPattern.numberPrefix || "") !== String(numbering.prefix || "")) {
    throw numberingError(
      "Prefix číselného radu vo Fakturuj.si sa nezhoduje s lokálnym číslovaním. Skontrolujte nastavenie pred synchronizáciou.",
    );
  }
  if (defaultPattern.documentNumberFormat === "CUSTOM"
    && String(defaultPattern.customNumberPattern || "") !== String(numbering.format || "")) {
    throw numberingError(
      "Vlastný formát číselného radu vo Fakturuj.si sa nezhoduje s lokálnym číslovaním. Skontrolujte nastavenie pred synchronizáciou.",
    );
  }
  const overlappingSeries = typeSeries.filter((entry) => (
    String(entry.numberPrefix || "") === String(defaultPattern.numberPrefix || "")
    && entry.documentNumberFormat === defaultPattern.documentNumberFormat
    && String(entry.customNumberPattern || "") === String(defaultPattern.customNumberPattern || "")
  ));
  if (overlappingSeries.length !== 1) {
    throw numberingError(
      "Vo Fakturuj.si existuje viac číselných radov s rovnakým formátom; bezpečný ďalší doklad nemožno určiť.",
    );
  }

  const clients = await fetchAllPages(
    `${baseUrl}/clients`,
    { companyId: remoteCompanyId },
    apiConfig,
    request,
  );
  const clientIds = clients.map((client) => String(client?._id || "")).filter(Boolean);
  if (clientIds.length === 0) {
    throw numberingError(
      "Vo Fakturuj.si sa nenašli klienti, preto nemožno overiť posledné číslo dokladu. Synchronizácia bola zablokovaná.",
    );
  }

  let documents;
  if (type === "DP") {
    const invoicesByClient = await mapWithConcurrency(clientIds, 4, (clientId) => fetchAllPages(
      `${baseUrl}/invoices`,
      { companyId: remoteCompanyId, clientId },
      apiConfig,
      request,
    ));
    const invoices = invoicesByClient.flatMap((clientInvoices, clientIndex) => (
      clientInvoices.map((invoice) => ({ invoice, clientId: clientIds[clientIndex] }))
    ));
    const creditNotesByInvoice = await mapWithConcurrency(invoices, 4, ({ invoice, clientId }) => {
      const invoiceId = String(invoice?._id || invoice?.id || "");
      if (!invoiceId) {
        throw numberingError(
          "Fakturuj.si vrátil faktúru bez ID; číslovanie dobropisu nemožno bezpečne overiť.",
          502,
        );
      }
      return fetchAllPages(
        `${baseUrl}/credit-notes`,
        { companyId: remoteCompanyId, clientId, invoiceId },
        apiConfig,
        request,
      );
    });
    documents = creditNotesByInvoice.flat();
  } else {
    const documentsByClient = await mapWithConcurrency(clientIds, 4, (clientId) => fetchAllPages(
      `${baseUrl}/${config.collection}`,
      { companyId: remoteCompanyId, clientId },
      apiConfig,
      request,
    ));
    documents = documentsByClient.flat();
  }
  const matchingNumbers = documents
    .map((document) => ({
      number: String(document?.[config.numberField] || ""),
      index: numbering.extract(document?.[config.numberField]),
    }))
    .filter((document) => document.number && document.index !== null);
  if (matchingNumbers.length === 0) {
    if (isYearBasedSeries(defaultPattern)) {
      return {
        lastNumber: null,
        nextNumber: numbering.formatNumber(1),
        lastIndex: 0,
        matchedCount: 0,
      };
    }
    throw numberingError(
      `Vo Fakturuj.si sa nenašiel doklad typu ${type} v aktuálnom číselnom rade a období. Nasledujúce číslo nemožno bezpečne určiť; synchronizácia bola zablokovaná.`,
    );
  }

  const last = matchingNumbers.reduce((highest, current) => (
    current.index > highest.index ? current : highest
  ));
  return {
    lastNumber: last.number,
    nextNumber: numbering.formatNumber(last.index + 1),
    lastIndex: last.index,
    matchedCount: matchingNumbers.length,
  };
}

module.exports = {
  assertDocumentNumberMatchesRemoteNext,
  getRemoteNextDocumentNumber,
};
