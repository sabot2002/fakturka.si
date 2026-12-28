const assert = require("node:assert/strict");
const test = require("node:test");
const { calculateCreditNoteTotal, validateCreditNote } = require("../creditNote");

const sourceInvoice = {
  docType: "PP",
  companyId: "company-1",
  clientId: "client-1",
  items: {
    item: [
      { quantity: 1, price: 100, discount: 0, vat: 23 },
      { quantity: 2, price: 10, discount: 0, vat: 0 },
    ],
  },
};

test("calculates a credit note from item values, including VAT and discounts", () => {
  assert.equal(calculateCreditNoteTotal({
    items: { item: { quantity: 2, price: 50, discount: 10, vat: 23 } },
  }), 110.7);
});

test("allows a partial credit and returns the remaining creditable amount", () => {
  const result = validateCreditNote(sourceInvoice, {
    companyId: "company-1",
    clientId: "client-1",
    items: { item: { quantity: 1, price: 50, discount: 0, vat: 23 } },
  });
  assert.deepEqual(result, {
    sourceTotal: 143,
    alreadyCredited: 0,
    creditTotal: 61.5,
    remainingAfter: 81.5,
    subtotal: 50,
    vatTotal: 11.5,
    discountTotal: 0,
    total: 61.5,
  });
});

test("prevents cumulative credit notes from exceeding the original invoice", () => {
  assert.throws(() => validateCreditNote(sourceInvoice, {
    companyId: "company-1",
    clientId: "client-1",
    items: { item: { quantity: 1, price: 50, vat: 23 } },
  }, [
    { items: { item: { quantity: 1, price: 100, vat: 23 } } },
  ]), /presahuje zostávajúcu sumu/);
});

test("allows a synchronized PP and still requires the same company and client", () => {
  const credit = {
    companyId: "company-1",
    clientId: "client-1",
    items: { item: { quantity: 1, price: 1, vat: 0 } },
  };
  assert.throws(() => validateCreditNote({ ...sourceInvoice, docType: "CP" }, credit), /iba k vyúčtovacej/);
  assert.equal(
    validateCreditNote({ ...sourceInvoice, remoteId: "remote-1" }, credit).creditTotal,
    1,
  );
  assert.throws(() => validateCreditNote(sourceInvoice, { ...credit, clientId: "other-client" }), /rovnakej firme/);
});

test("rejects invalid credit-note item values", () => {
  assert.throws(() => calculateCreditNoteTotal({
    items: { item: { quantity: 0, price: 10, vat: 23 } },
  }), /neplatné hodnoty/);
});
