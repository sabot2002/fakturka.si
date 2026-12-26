const STATES_BY_TYPE = Object.freeze({
  CP: Object.freeze([
    "CREATED",
    "SENT",
    "ACCEPTED",
    "REJECTED",
    "ORDERED",
    "PARTIALLY_INVOICED",
    "CONVERTED_TO_INVOICE",
  ]),
  ZP: Object.freeze([
    "CREATED",
    "SENT",
    "PAID",
    "PARTIALLY_PAID",
    "NOT_PAID",
    "NOT_PAID_EXPIRED",
    "CANCELED",
    "CONVERTED_TO_INVOICE",
  ]),
  PP: Object.freeze(["CREATED", "SENT", "PAID", "PARTIALLY_PAID", "NOT_PAID", "CANCELED"]),
  VF: Object.freeze(["CREATED", "SENT", "PAID", "PARTIALLY_PAID", "NOT_PAID", "CANCELED"]),
});

const LOCKED_QUOTATION_STATES = new Set([
  "ACCEPTED",
  "ORDERED",
  "PARTIALLY_INVOICED",
  "CONVERTED_TO_INVOICE",
]);

const API_STATE_ENDPOINTS = Object.freeze({
  CP: Object.freeze({ path: "/quotations/state", idField: "quotationId" }),
  ZP: Object.freeze({ path: "/advance-invoices/state", idField: "advanceInvoiceId" }),
  PP: Object.freeze({ path: "/invoices/state", idField: "invoiceId" }),
  VF: Object.freeze({ path: "/invoices/state", idField: "invoiceId" }),
});

const PAYMENT_METHOD_LABELS = Object.freeze({
  BANK_TRANSFER: "Bankový prevod",
  CASH: "Hotovosť",
  CARD: "Platobná karta",
  ONLINE_PAYMENT: "Online platba",
  CASH_ON_DELIVERY: "Dobierka",
  DIRECT_DEBIT: "Inkaso",
  QR_PAYMENT: "QR platba",
  CHECK: "Šek",
});

function getAllowedDocumentStates(docType) {
  return STATES_BY_TYPE[String(docType || "").toUpperCase()] || null;
}

function buildRemoteStateRequest(docType, state, remoteId, options = {}) {
  const normalizedType = String(docType || "").toUpperCase();
  const allowedStates = getAllowedDocumentStates(normalizedType);
  if (!allowedStates || !allowedStates.includes(state)) {
    throw new RangeError(`Stav „${state}“ nie je platný pre doklad typu ${normalizedType || "neznámy"}.`);
  }
  if (normalizedType === "CP" && !remoteId && state !== "CREATED") {
    throw new RangeError("Cenová ponuka musí byť najprv odoslaná do Fakturuj.si; dovtedy zostáva v stave Vytvorená.");
  }

  if (!remoteId) return null;
  const endpoint = API_STATE_ENDPOINTS[normalizedType];
  const body = { [endpoint.idField]: remoteId, state };
  if (normalizedType === "ZP" && state === "PAID") {
    const paidAt = Number(options.paidAt);
    if (!Number.isSafeInteger(paidAt) || paidAt < 946684800000) {
      throw new RangeError("Pri označení zálohovej faktúry ako zaplatenej zadajte platný dátum úhrady.");
    }
    body.paidAt = paidAt;
  }
  return {
    path: endpoint.path,
    body,
  };
}

function buildRemotePaymentRequest(docType, remoteId, payment) {
  const normalizedType = String(docType || "").toUpperCase();
  if (!["PP", "VF"].includes(normalizedType) || !remoteId) {
    throw new RangeError("Platbu možno synchronizovať iba pre vyúčtovaciu faktúru vytvorenú vo Fakturuj.si.");
  }

  const amount = Number(payment?.amount);
  const date = Number(payment?.date);
  const paymentMethod = String(payment?.paymentMethod || "").toUpperCase();
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new RangeError("Suma úhrady musí byť kladné číslo.");
  }
  if (!Number.isSafeInteger(date) || date < 946684800000) {
    throw new RangeError("Dátum úhrady nie je platný.");
  }
  if (!Object.hasOwn(PAYMENT_METHOD_LABELS, paymentMethod)) {
    throw new RangeError("Vyberte platný spôsob úhrady.");
  }

  const body = {
    amount: Math.round(amount * 100) / 100,
    date,
    note: `Spôsob úhrady: ${PAYMENT_METHOD_LABELS[paymentMethod]}`,
  };
  const reference = String(payment?.reference || "").trim();
  const bankAccountIban = String(payment?.bankAccountIban || "").trim();
  if (reference.length > 64) throw new RangeError("Referencia platby môže mať najviac 64 znakov.");
  if (bankAccountIban.length > 42) throw new RangeError("IBAN môže mať najviac 42 znakov.");
  if (reference) body.reference = reference;
  if (bankAccountIban) body.bankAccountIban = bankAccountIban;

  return {
    path: `/invoices/${encodeURIComponent(remoteId)}/payments`,
    body,
  };
}

function getInvoiceRemainingAmount(invoice) {
  if (!Array.isArray(invoice?.payments)) {
    throw new TypeError("Fakturuj.si nevrátilo zoznam platieb faktúry.");
  }
  const total = Number(invoice.totalSum ?? invoice.totals?.gross);
  if (!Number.isFinite(total) || total < 0) {
    throw new TypeError("Fakturuj.si nevrátilo platnú celkovú sumu faktúry.");
  }
  const paidTotal = invoice.payments.reduce((sum, payment) => {
    const amount = Number(payment?.amount);
    if (!Number.isFinite(amount)) {
      throw new TypeError("Fakturuj.si vrátilo neplatnú sumu platby faktúry.");
    }
    return sum + amount;
  }, 0);
  return Math.max(0, Math.round((total - paidTotal) * 100) / 100);
}

function getAdvanceInvoicePaymentState(paidTotal, invoiceTotal) {
  const paid = Number(paidTotal);
  const total = Number(invoiceTotal);
  if (!Number.isFinite(paid) || !Number.isFinite(total) || paid <= 0 || total <= 0) {
    return null;
  }
  return paid >= total - 0.001 ? "PAID" : "PARTIALLY_PAID";
}

function getAdvanceInvoicePaidAt(payments, invoiceTotal) {
  const totalCents = Math.round(Number(invoiceTotal) * 100);
  if (!Array.isArray(payments) || !Number.isSafeInteger(totalCents) || totalCents <= 0) {
    return null;
  }

  let paidCents = 0;
  for (const payment of payments) {
    const amountCents = Math.round(Number(payment?.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) continue;
    paidCents += amountCents;
    if (paidCents < totalCents) continue;

    const paymentDate = String(payment?.paymentDate || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) return null;
    const paidAt = Date.parse(`${paymentDate}T00:00:00.000Z`);
    return Number.isSafeInteger(paidAt)
      && new Date(paidAt).toISOString().slice(0, 10) === paymentDate
      ? paidAt
      : null;
  }
  return null;
}

function isRemoteInvoiceContentLocked(document) {
  const number = String(document?.number || "").toUpperCase();
  const declaredType = String(document?.docType || "").toUpperCase();
  const docType = (declaredType === "FA" ? "PP" : declaredType)
    || (number.includes("VF") ? "VF"
      : number.includes("PP") || number.includes("FA") ? "PP"
        : "");
  return ["PP", "VF"].includes(docType) && Boolean(document?.remoteId);
}

function getQuotationStateChangeError(currentState, nextState, isAdmin) {
  const current = String(currentState || "CREATED").toUpperCase();
  const next = String(nextState || "").toUpperCase();
  if (!LOCKED_QUOTATION_STATES.has(current) || current === next) return null;
  if (current === "ACCEPTED" && next === "CREATED") {
    return isAdmin
      ? null
      : { status: 403, error: "Iba Administrátor môže vrátiť schválenú cenovú ponuku do stavu Vytvorená." };
  }
  return {
    status: 409,
    error: "Tento stav cenovej ponuky nemožno zmeniť. Administrátor môže vrátiť iba schválenú ponuku do stavu Vytvorená.",
  };
}

function hasAdvanceInvoicePayments(invoice) {
  if (!Array.isArray(invoice?.payments)) {
    throw new TypeError("Fakturuj.si nevrátilo zoznam platieb zálohovej faktúry.");
  }
  const state = String(invoice.state || "").toUpperCase();
  return invoice.payments.length > 0
    || Number(invoice.paidTotal) > 0
    || Boolean(invoice.paidAt)
    || ["PAID", "PARTIALLY_PAID", "CONVERTED_TO_INVOICE"].includes(state);
}

function getAdvanceInvoiceStateChangeError(currentState, nextState, isAdmin, hasPayments) {
  const current = String(currentState || "CREATED").toUpperCase();
  const next = String(nextState || "").toUpperCase();
  if (next !== "CREATED" || current === next) return null;
  if (hasPayments) {
    return {
      status: 409,
      error: "Zálohovú faktúru s prijatou úhradou nemožno vrátiť do stavu „Vytvorená“ ani upraviť.",
    };
  }
  if (current !== "SENT") {
    return {
      status: 409,
      error: "Zálohovú faktúru možno vrátiť do stavu „Vytvorená“ iba zo stavu „Odoslaná zákazníkovi“.",
    };
  }
  if (!isAdmin) {
    return {
      status: 403,
      error: "Iba Administrátor môže vrátiť zálohovú faktúru do stavu „Vytvorená“.",
    };
  }
  return null;
}

module.exports = {
  LOCKED_QUOTATION_STATES,
  buildRemotePaymentRequest,
  buildRemoteStateRequest,
  getAdvanceInvoicePaidAt,
  getAdvanceInvoicePaymentState,
  getAdvanceInvoiceStateChangeError,
  getAllowedDocumentStates,
  getInvoiceRemainingAmount,
  isRemoteInvoiceContentLocked,
  getQuotationStateChangeError,
  hasAdvanceInvoicePayments,
};
