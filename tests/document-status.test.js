const assert = require("node:assert/strict");
const test = require("node:test");
const {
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
} = require("../documentStatus");

test("builds the matching Fakturuj.si state request for each invoice type", () => {
  assert.deepEqual(buildRemoteStateRequest("ZP", "PAID", "advance-id", { paidAt: 1764892800000 }), {
    path: "/advance-invoices/state",
    body: { advanceInvoiceId: "advance-id", state: "PAID", paidAt: 1764892800000 },
  });
  assert.deepEqual(buildRemoteStateRequest("ZP", "SENT", "advance-id"), {
    path: "/advance-invoices/state",
    body: { advanceInvoiceId: "advance-id", state: "SENT" },
  });
  assert.deepEqual(buildRemoteStateRequest("VF", "PARTIALLY_PAID", "invoice-id"), {
    path: "/invoices/state",
    body: { invoiceId: "invoice-id", state: "PARTIALLY_PAID" },
  });
});

test("requires and sends the actual payment date for a paid remote advance invoice", () => {
  assert.throws(
    () => buildRemoteStateRequest("ZP", "PAID", "advance-id"),
    /dátum úhrady/,
  );
  assert.deepEqual(
    buildRemoteStateRequest("ZP", "NOT_PAID_EXPIRED", "advance-id"),
    {
      path: "/advance-invoices/state",
      body: { advanceInvoiceId: "advance-id", state: "NOT_PAID_EXPIRED" },
    },
  );
});

test("synchronizes every supported advance-invoice state", () => {
  const states = [
    "CREATED",
    "SENT",
    "PAID",
    "PARTIALLY_PAID",
    "NOT_PAID",
    "NOT_PAID_EXPIRED",
    "CANCELED",
    "CONVERTED_TO_INVOICE",
  ];
  for (const state of states) {
    const request = buildRemoteStateRequest(
      "ZP",
      state,
      "advance-id",
      state === "PAID" ? { paidAt: 1764892800000 } : {},
    );
    assert.equal(request.path, "/advance-invoices/state");
    assert.equal(request.body.state, state);
    assert.equal("paidAt" in request.body, state === "PAID");
  }
});

test("derives advance-invoice payment state and completion date from local payments", () => {
  assert.equal(getAdvanceInvoicePaymentState(0, 400), null);
  assert.equal(getAdvanceInvoicePaymentState(150, 400), "PARTIALLY_PAID");
  assert.equal(getAdvanceInvoicePaymentState(400, 400), "PAID");
  assert.equal(getAdvanceInvoicePaymentState(399.9995, 400), "PAID");

  assert.equal(getAdvanceInvoicePaidAt([
    { amount: 150, paymentDate: "2026-12-03" },
    { amount: 250, paymentDate: "2026-12-04" },
  ], 400), Date.parse("2026-12-04T00:00:00.000Z"));
  assert.equal(getAdvanceInvoicePaidAt([
    { amount: 150, paymentDate: "2026-12-03" },
  ], 400), null);
  assert.equal(getAdvanceInvoicePaidAt([
    { amount: 400, paymentDate: "not-a-date" },
  ], 400), null);
});

test("builds a documented remote payment request and saves the method in its note", () => {
  assert.deepEqual(
    buildRemotePaymentRequest("PP", "invoice-id", {
      amount: 125.5,
      date: 1764892800000,
      paymentMethod: "BANK_TRANSFER",
      bankAccountIban: "SK12 1100 0000 0029 1234 5678",
      reference: "PAY-123",
    }),
    {
      path: "/invoices/invoice-id/payments",
      body: {
        amount: 125.5,
        date: 1764892800000,
        note: "Spôsob úhrady: Bankový prevod",
        bankAccountIban: "SK12 1100 0000 0029 1234 5678",
        reference: "PAY-123",
      },
    },
  );
  assert.throws(
    () => buildRemotePaymentRequest("ZP", "advance-id", {
      amount: 10,
      date: 1764892800000,
      paymentMethod: "CASH",
    }),
    /vyúčtovaciu faktúru/,
  );
});

test("calculates the unpaid balance from remote invoice payments", () => {
  assert.equal(getInvoiceRemainingAmount({
    totalSum: 100,
    payments: [{ amount: 25 }, { amount: 10.5 }],
  }), 64.5);
  assert.equal(getInvoiceRemainingAmount({
    totals: { gross: 40 },
    payments: [{ amount: 50 }],
  }), 0);
  assert.throws(() => getInvoiceRemainingAmount({ totalSum: 100 }), /zoznam platieb/);
});

test("locks content only after a PP or VF has a Fakturuj.si document", () => {
  assert.equal(isRemoteInvoiceContentLocked({ docType: "PP", remoteId: "invoice-id" }), true);
  assert.equal(isRemoteInvoiceContentLocked({ docType: "VF", remoteId: "invoice-id" }), true);
  assert.equal(isRemoteInvoiceContentLocked({ docType: "PP" }), false);
  assert.equal(isRemoteInvoiceContentLocked({ docType: "ZP", remoteId: "advance-id" }), false);
});

test("validates states by document type and supports local-only states", () => {
  assert.equal(getAllowedDocumentStates("PP").includes("NOT_PAID_EXPIRED"), false);
  assert.equal(buildRemoteStateRequest("ZP", "SENT", null), null);
  assert.throws(() => buildRemoteStateRequest("PP", "NOT_PAID_EXPIRED", "invoice-id"), RangeError);
});

test("builds the invoice endpoint request for every supported PP state", () => {
  for (const state of ["CREATED", "SENT", "PAID", "PARTIALLY_PAID", "NOT_PAID", "CANCELED"]) {
    assert.deepEqual(buildRemoteStateRequest("PP", state, "invoice-id"), {
      path: "/invoices/state",
      body: { invoiceId: "invoice-id", state },
    });
  }
});

test("keeps an unsynchronized quotation in CREATED state", () => {
  assert.equal(buildRemoteStateRequest("CP", "CREATED", null), null);
  assert.throws(() => buildRemoteStateRequest("CP", "SENT", null), /odoslaná do Fakturuj/i);
  assert.deepEqual(buildRemoteStateRequest("CP", "ACCEPTED", "quotation-id"), {
    path: "/quotations/state",
    body: { quotationId: "quotation-id", state: "ACCEPTED" },
  });
});

test("allows only an Administrator to reset an accepted quotation to CREATED", () => {
  assert.equal(getQuotationStateChangeError("ACCEPTED", "CREATED", true), null);
  assert.deepEqual(getQuotationStateChangeError("ACCEPTED", "CREATED", false), {
    status: 403,
    error: "Iba Administrátor môže vrátiť schválenú cenovú ponuku do stavu Vytvorená.",
  });
  assert.equal(getQuotationStateChangeError("CREATED", "ACCEPTED", false), null);
  assert.equal(getQuotationStateChangeError("CREATED", "SENT", false), null);
  assert.equal(getQuotationStateChangeError("ACCEPTED", "SENT", true).status, 409);
  assert.equal(getQuotationStateChangeError("ORDERED", "CREATED", true).status, 409);
});

test("resets the existing remote quotation by ID instead of creating a new number", () => {
  assert.deepEqual(
    buildRemoteStateRequest("CP", "CREATED", "existing-quotation-id"),
    {
      path: "/quotations/state",
      body: { quotationId: "existing-quotation-id", state: "CREATED" },
    },
  );
});

test("allows only an Administrator to reset an unpaid sent advance invoice", () => {
  assert.equal(getAdvanceInvoiceStateChangeError("SENT", "CREATED", true, false), null);
  assert.deepEqual(getAdvanceInvoiceStateChangeError("SENT", "CREATED", false, false), {
    status: 403,
    error: "Iba Administrátor môže vrátiť zálohovú faktúru do stavu „Vytvorená“.",
  });
  assert.equal(getAdvanceInvoiceStateChangeError("SENT", "CREATED", true, true).status, 409);
  assert.equal(getAdvanceInvoiceStateChangeError("PAID", "CREATED", true, false).status, 409);
});

test("detects received advance-invoice payments even while the state is SENT", () => {
  assert.equal(hasAdvanceInvoicePayments({ state: "SENT", payments: [] }), false);
  assert.equal(hasAdvanceInvoicePayments({ state: "SENT", payments: [{ amount: 25 }] }), true);
  assert.equal(hasAdvanceInvoicePayments({ state: "SENT", paidTotal: 25, payments: [] }), true);
  assert.equal(hasAdvanceInvoicePayments({ state: "SENT", paidAt: 123, payments: [] }), true);
  assert.equal(hasAdvanceInvoicePayments({ state: "PARTIALLY_PAID", payments: [] }), true);
  assert.equal(hasAdvanceInvoicePayments({ state: "CONVERTED_TO_INVOICE", payments: [] }), true);
  assert.throws(() => hasAdvanceInvoicePayments({ state: "SENT" }), /zoznam platieb/);
});
