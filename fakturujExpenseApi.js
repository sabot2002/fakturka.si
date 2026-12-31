const axios = require("axios");
const { fetchFakturujSupplierContacts } = require("./fakturujSupplierSync");

const PATCH_FIELDS = new Set([
  "categoryId",
  "currency",
  "deliveryDate",
  "description",
  "dueDate",
  "expenseNumber",
  "isReverseCharge",
  "issueDate",
  "name",
  "originalInvoiceNumber",
  "paymentMethod",
  "price",
  "receivedAt",
  "state",
  "supplierId",
  "supplierInvoiceNumber",
  "type",
  "variableSymbol",
  "vatAmount",
  "vatBreakdown",
  "items",
  "costCenterId",
  "tags",
]);

function expenseUrl(apiConfig, suffix = "") {
  if (!apiConfig?.url || !apiConfig?.key || !apiConfig?.fakturujCompanyId) {
    throw new Error("Pre firmu nie je nakonfigurované API Fakturuj.si.");
  }
  return `${apiConfig.url.replace(/\/+$/, "")}${suffix}`;
}

function expenseHeaders(apiConfig) {
  return { Authorization: `Bearer ${apiConfig.key}` };
}

function wrapApiError(error) {
  if (error instanceof Error && !error.response) return error;
  const response = error.response;
  const data = response?.data;
  const messages = Array.isArray(data)
    ? data.flatMap((item) => (Array.isArray(item?.fields) ? item.fields : []))
      .map((field) => field.message)
      .filter(Boolean)
    : [];
  const message = messages.join(" ") || data?.message || data?.error
    || `Fakturuj.si API odpovedalo (HTTP ${response?.status || "neznáma chyba"}).`;
  const wrapped = new Error(message);
  wrapped.status = response?.status >= 400 && response.status <= 599 ? response.status : 502;
  return wrapped;
}

async function fetchExpenseDetail({ apiConfig, expenseId, request = (...args) => axios.get(...args) }) {
  try {
    const response = await request(
      expenseUrl(apiConfig, `/expenses/${encodeURIComponent(expenseId)}`),
      { headers: expenseHeaders(apiConfig), timeout: 30000 },
    );
    if (response.data?.success !== true || !response.data.data || typeof response.data.data !== "object") {
      throw new Error("Detail nákladu z Fakturuj.si nemá očakávaný formát.");
    }
    return response.data.data;
  } catch (error) {
    throw wrapApiError(error);
  }
}

async function createExpense({
  apiConfig,
  payload,
  request = (...args) => axios.post(...args),
}) {
  try {
    const response = await request(
      expenseUrl(apiConfig, "/expenses"),
      payload,
      { headers: expenseHeaders(apiConfig), timeout: 30000 },
    );
    if (response.data?.success !== true || !/^[a-f0-9]{24}$/i.test(String(response.data.id || ""))) {
      const error = new Error("Odpoveď pri vytvorení nákladu z Fakturuj.si nemá očakávaný formát.");
      error.remoteOutcomeUnknown = true;
      throw error;
    }
    return {
      id: String(response.data.id),
      number: response.data.number == null ? "" : String(response.data.number),
    };
  } catch (error) {
    const wrapped = wrapApiError(error);
    wrapped.remoteOutcomeUnknown = error.remoteOutcomeUnknown
      || !error.response
      || error.response.status >= 500;
    throw wrapped;
  }
}

async function attachExpenseReceipt({
  apiConfig,
  expenseId,
  buffer,
  filename,
  contentType,
  request = (...args) => axios.post(...args),
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("Príloha nákladu je prázdna alebo nemá platný formát.");
  }
  const form = new FormData();
  form.append("receipt", new Blob([buffer], { type: contentType }), filename);
  try {
    const response = await request(
      expenseUrl(apiConfig, `/expenses/${encodeURIComponent(expenseId)}/receipt`),
      form,
      { headers: expenseHeaders(apiConfig), timeout: 60000 },
    );
    if (response.data?.success !== true
      || String(response.data.expenseId) !== String(expenseId)
      || !response.data.fileId) {
      throw new Error("Odpoveď pri nahrávaní prílohy do Fakturuj.si nemá očakávaný formát.");
    }
    return response.data;
  } catch (error) {
    throw wrapApiError(error);
  }
}

async function fetchExpenseSuppliers({ apiConfig, request = (...args) => axios.get(...args) }) {
  try {
    const suppliers = await fetchFakturujSupplierContacts({ apiConfig, request });
    return suppliers.map(({ id, name, ico, dic }) => ({ id, name, ico, dic }));
  } catch (error) {
    throw wrapApiError(error);
  }
}

async function patchExpense({ apiConfig, expenseId, changes, request = (...args) => axios.patch(...args) }) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new Error("Údaje na úpravu nákladu nemajú platný formát.");
  }
  const unsupported = Object.keys(changes).filter((key) => !PATCH_FIELDS.has(key));
  if (unsupported.length) {
    throw new Error(`API Fakturuj.si nepodporuje úpravu polí: ${unsupported.join(", ")}.`);
  }
  if (Object.keys(changes).length === 0) {
    throw new Error("Nie sú zadané žiadne zmeny nákladu.");
  }
  try {
    const response = await request(
      expenseUrl(apiConfig, `/expenses/${encodeURIComponent(expenseId)}`),
      changes,
      { headers: expenseHeaders(apiConfig), timeout: 30000 },
    );
    if (response.data?.success !== true || !response.data.data || typeof response.data.data !== "object") {
      throw new Error("Odpoveď pri úprave nákladu z Fakturuj.si nemá očakávaný formát.");
    }
    return response.data.data;
  } catch (error) {
    throw wrapApiError(error);
  }
}

async function patchExpenseState({
  apiConfig,
  expenseId,
  state,
  paidAt,
  request = (...args) => axios.patch(...args),
}) {
  if (!["NOT_PAID", "PARTIALLY_PAID", "PAID"].includes(state)) {
    throw new Error("Stav musí byť NOT_PAID, PARTIALLY_PAID alebo PAID.");
  }
  if (paidAt != null && (!Number.isSafeInteger(paidAt) || paidAt < 0)) {
    throw new Error("Dátum úhrady nemá platný formát.");
  }
  const body = { expenseId, state };
  if (state === "PAID" && paidAt != null) body.paidAt = paidAt;
  try {
    const response = await request(
      expenseUrl(apiConfig, "/expenses/state"),
      body,
      { headers: expenseHeaders(apiConfig), timeout: 30000 },
    );
    if (response.data?.success !== true
      || String(response.data.id) !== String(expenseId)
      || response.data.state !== state) {
      throw new Error("Odpoveď pri zmene stavu z Fakturuj.si nemá očakávaný formát.");
    }
    return response.data;
  } catch (error) {
    throw wrapApiError(error);
  }
}

async function deleteExpense({ apiConfig, expenseId, request = (...args) => axios.delete(...args) }) {
  try {
    const response = await request(
      expenseUrl(apiConfig, `/expenses/${encodeURIComponent(expenseId)}`),
      { headers: expenseHeaders(apiConfig), timeout: 30000 },
    );
    if (response.data?.success !== true) {
      throw new Error("Fakturuj.si nepotvrdil odstránenie nákladu.");
    }
    return response.data;
  } catch (error) {
    throw wrapApiError(error);
  }
}

module.exports = {
  attachExpenseReceipt,
  createExpense,
  deleteExpense,
  fetchExpenseDetail,
  fetchExpenseSuppliers,
  patchExpense,
  patchExpenseState,
};
