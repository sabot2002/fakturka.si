const ADVANCE_PAYMENT_STATES = new Set([
  "PAID",
  "PARTIALLY_PAID",
  "SENT",
]);

function buildAdvancePaymentRequest(remoteId, payment) {
  const id = String(remoteId || "").trim();
  if (!id) throw new RangeError("Zálohová faktúra ešte nie je synchronizovaná s Fakturuj.si.");

  const amount = Number(payment?.amount);
  if (!Number.isFinite(amount) || amount <= 0
    || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-8) {
    throw new RangeError("Suma platby musí byť kladná a zaokrúhlená na centy.");
  }

  const paymentDate = String(payment?.paymentDate || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    throw new RangeError("Zadajte platný dátum prijatia platby.");
  }
  const date = Date.parse(`${paymentDate}T00:00:00.000Z`);
  if (!Number.isSafeInteger(date) || new Date(date).toISOString().slice(0, 10) !== paymentDate) {
    throw new RangeError("Zadajte platný dátum prijatia platby.");
  }

  const requestId = String(payment?.requestId || "");
  if (!/^[A-Za-z0-9-]{1,36}$/.test(requestId)) {
    throw new RangeError("Chýba platný identifikátor opakovanej požiadavky.");
  }

  const body = { amount: Math.round(amount * 100) / 100, date };
  const bankAccountIban = String(payment?.bankAccountIban || "").trim();
  const note = String(payment?.note || "").trim();
  const reference = String(payment?.reference || "").trim();
  if (bankAccountIban.length > 42) throw new RangeError("IBAN môže mať najviac 42 znakov.");
  if (note.length > 500) throw new RangeError("Poznámka k platbe môže mať najviac 500 znakov.");
  if (reference.length > 64) throw new RangeError("Referencia platby môže mať najviac 64 znakov.");
  if (bankAccountIban) body.bankAccountIban = bankAccountIban;
  if (note) body.note = note;
  if (reference) body.reference = reference;

  return {
    path: `/advance-invoices/${encodeURIComponent(id)}/payments`,
    body,
    idempotencyKey: requestId,
  };
}

function parseAdvancePaymentResponse(response) {
  const result = response?.data || response;
  const state = String(result?.state || "").toUpperCase();
  const paidTotal = Number(result?.paidTotal);
  const remaining = Number(result?.remaining);
  if (result?.success !== true
    || !String(result.id || "").trim()
    || !ADVANCE_PAYMENT_STATES.has(state)
    || !Number.isFinite(paidTotal)
    || paidTotal < 0
    || !Number.isFinite(remaining)
    || remaining < 0) {
    throw new TypeError("Fakturuj.si vrátilo neúplné údaje po zaevidovaní platby.");
  }

  const paidAt = result.paidAt == null ? null : Number(result.paidAt);
  if (paidAt !== null && (!Number.isSafeInteger(paidAt) || paidAt < 946684800000)) {
    throw new TypeError("Fakturuj.si vrátilo neplatný dátum úhrady.");
  }

  return {
    paymentId: String(result.id),
    state,
    paidAt,
    paidTotal,
    remaining,
    currency: String(result.currency || ""),
  };
}

module.exports = { buildAdvancePaymentRequest, parseAdvancePaymentResponse };
