const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildFakturujExpensePayload,
  findDuplicateExpense,
  normalizeManualExpenseInput,
} = require("../manualExpense");

function createExpense(overrides = {}) {
  return normalizeManualExpenseInput({
    name: "Faktúra za služby",
    supplierInvoiceNumber: "FA-2026-01",
    supplierContactId: "supplier-contact-1",
    supplier: {
      name: "Dodávateľ, s. r. o.",
      ico: "12345678",
      dic: "2020304050",
      iban: "SK1200000000000000000000",
    },
    issueDate: "2026-12-01",
    receivedAt: "2026-12-02",
    price: "120.50",
    vatAmount: "20.50",
    currency: "EUR",
    state: "PAID",
    paidAt: "2026-12-15",
    items: [{
      name: "Konzultácia",
      quantity: "0.125",
      unit: "hod.",
      price: "800",
      vatRate: "20",
    }],
    ...overrides,
  }, {
    companyId: "company-1",
    remoteId: "a".repeat(24),
    company: { name: "Vertis s. r. o.", ico: "87654321" },
    now: Date.UTC(2026, 11, 20),
  });
}

test("manual expenses retain supplier, invoice, dates, line items, and local-only source", () => {
  const expense = createExpense();

  assert.equal(expense.source, "MANUAL");
  assert.equal(expense.rawData.localOnly, true);
  assert.equal(expense.rawData.manualSupplier.name, "Dodávateľ, s. r. o.");
  assert.equal(expense.rawData.supplierContactId, "supplier-contact-1");
  assert.equal(expense.rawData.manualSupplier.iban, "SK1200000000000000000000");
  assert.equal(expense.companyId, "company-1");
  assert.equal(expense.issueDate, Date.UTC(2026, 11, 1));
  assert.equal(expense.paidAt, Date.UTC(2026, 11, 15));
  assert.equal(expense.rawData.items[0].quantity, 0.125);
  assert.equal(expense.rawData.company.title, "Vertis s. r. o.");
});

test("manual expenses reject invalid dates and require a date for paid invoices", () => {
  assert.throws(
    () => createExpense({ issueDate: "2026-02-30" }),
    /platný dátum/,
  );
  assert.throws(
    () => createExpense({ state: "PAID", paidAt: "" }),
    /Dátum úhrady/,
  );
});

test("duplicate detection matches supplier invoice identity without blocking other suppliers", () => {
  const candidate = createExpense();
  const existing = {
    remoteId: "b".repeat(24),
    supplierInvoiceNumber: "fa-2026-01",
    manualSupplier: { name: "Different spelling", ico: "12345678" },
  };
  const otherSupplier = {
    ...existing,
    remoteId: "c".repeat(24),
    manualSupplier: { name: "Iný dodávateľ", ico: "11223344" },
  };

  assert.equal(findDuplicateExpense([existing], candidate), existing);
  assert.equal(findDuplicateExpense([otherSupplier], candidate), null);
  assert.equal(findDuplicateExpense([candidate], candidate, candidate.remoteId), null);
});

test("manual expense payload translates local fields to the Fakturuj create contract", () => {
  const expense = createExpense();
  const payload = buildFakturujExpensePayload(expense.rawData, {
    fakturujCompanyId: "remote-company",
    supplierId: "b".repeat(24),
  });

  assert.equal(payload.companyId, "remote-company");
  assert.equal(payload.supplierId, "b".repeat(24));
  assert.equal(payload.type, "RECEIVED_INVOICE");
  assert.equal(payload.supplierInvoiceNumber, "FA-2026-01");
  assert.equal(payload.receivedAt, Date.UTC(2026, 11, 2));
  assert.equal(payload.items[0].name, "Konzultácia");
  assert.equal(payload.paymentMethod, undefined);
  assert.equal(payload.categoryId, undefined);
  assert.throws(
    () => buildFakturujExpensePayload({ ...expense.rawData, name: "x".repeat(201) }, {
      fakturujCompanyId: "remote-company",
      supplierId: "b".repeat(24),
    }),
    /najviac 200 znakov/,
  );
});
