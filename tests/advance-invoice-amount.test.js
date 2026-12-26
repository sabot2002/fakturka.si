const assert = require("node:assert/strict");
const test = require("node:test");
const { getAdvanceInvoiceAmounts, getAdvanceInvoiceTotal } = require("../documentStore");

test("falls back to the positive invoice total when the requested advance is zero", () => {
  assert.equal(getAdvanceInvoiceTotal({
    summary: {
      advanceRequested: "0.00 €",
      grandTotal: "90.00 €",
    },
  }), 90);
});

test("skips a malformed requested amount when a valid document total is available", () => {
  assert.equal(getAdvanceInvoiceTotal({
    summary: {
      advanceRequested: "unknown",
      grandTotal: "90.00 €",
    },
  }), 90);
});

test("reads legacy advance amounts and XML amount objects", () => {
  assert.equal(getAdvanceInvoiceTotal({
    summary: { advancePayment: "90,00 €" },
  }), 90);
  assert.equal(getAdvanceInvoiceTotal({
    summary: {
      advanceRequested: { "#text": "90.00 €", "@_currency": "EUR" },
    },
  }), 90);
});

test("uses the invoice total and received amount when preparing settlement", () => {
  assert.deepEqual(getAdvanceInvoiceAmounts({
    summary: {
      advanceRequested: "0.00 €",
      grandTotal: "90.00 €",
    },
    isPaid: true,
    paidTotal: 90,
  }), {
    advanceRequestedAmount: 90,
    advancePaymentAmount: 90,
  });

  assert.deepEqual(getAdvanceInvoiceAmounts({
    summary: {
      advanceRequested: "90.00 €",
      grandTotal: "90.00 €",
    },
    paidTotal: 35,
    isPaid: false,
  }), {
    advanceRequestedAmount: 90,
    advancePaymentAmount: 35,
  });
});
