const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildAdvancePaymentRequest,
  parseAdvancePaymentResponse,
} = require("../fakturujAdvancePayment");

test("builds an idempotent payment request for a Fakturuj.si advance invoice", () => {
  assert.deepEqual(
    buildAdvancePaymentRequest("advance/id", {
      amount: 125.5,
      paymentDate: "2026-12-08",
      requestId: "c2d10b58-87f0-4b79-b9be-09ed38be62c1",
      bankAccountIban: "SK12 1100 0000 0029 1234 5678",
      note: "Prijatá záloha",
      reference: "PAY-123",
    }),
    {
      path: "/advance-invoices/advance%2Fid/payments",
      body: {
        amount: 125.5,
        date: Date.parse("2026-12-08T00:00:00.000Z"),
        bankAccountIban: "SK12 1100 0000 0029 1234 5678",
        note: "Prijatá záloha",
        reference: "PAY-123",
      },
      idempotencyKey: "c2d10b58-87f0-4b79-b9be-09ed38be62c1",
    },
  );
});

test("rejects invalid payment details and unsynchronized advance invoices", () => {
  const validPayment = {
    amount: 100,
    paymentDate: "2026-12-08",
    requestId: "request-1",
  };
  assert.throws(() => buildAdvancePaymentRequest("", validPayment), /synchronizovaná/);
  assert.throws(
    () => buildAdvancePaymentRequest("advance-1", { ...validPayment, amount: 0 }),
    /kladná/,
  );
  assert.throws(
    () => buildAdvancePaymentRequest("advance-1", { ...validPayment, amount: 1.001 }),
    /centy/,
  );
  assert.throws(
    () => buildAdvancePaymentRequest("advance-1", { ...validPayment, paymentDate: "2026-02-30" }),
    /dátum/,
  );
  assert.throws(
    () => buildAdvancePaymentRequest("advance-1", { ...validPayment, requestId: "bad key" }),
    /identifikátor/,
  );
});

test("parses a successful remote payment response and rejects incomplete responses", () => {
  assert.deepEqual(
    parseAdvancePaymentResponse({
      success: true,
      id: "payment-1",
      state: "PARTIALLY_PAID",
      paidAt: null,
      paidTotal: 125.5,
      remaining: 74.5,
      currency: "EUR",
    }),
    {
      paymentId: "payment-1",
      state: "PARTIALLY_PAID",
      paidAt: null,
      paidTotal: 125.5,
      remaining: 74.5,
      currency: "EUR",
    },
  );
  assert.throws(
    () => parseAdvancePaymentResponse({ success: true, id: "p", state: "PAID" }),
    /neúplné údaje/,
  );
  assert.throws(
    () => parseAdvancePaymentResponse({
      success: true,
      id: "p",
      state: "PAID",
      paidAt: 1,
      paidTotal: 100,
      remaining: 0,
    }),
    /dátum úhrady/,
  );
});
