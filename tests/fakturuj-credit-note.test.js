const assert = require("node:assert/strict");
const test = require("node:test");
const { buildFakturujCreditNotePayload } = require("../fakturujCreditNote");

test("builds a linked, partial credit-note payload and holds Peppol until customer delivery", () => {
  const payload = buildFakturujCreditNotePayload({
    document: {
      number: "DP26001",
      issueDate: "2026-12-28",
      deliveryDate: "2026-12-28",
      validUntil: "2027-01-11",
    },
    sourceInvoiceId: "6650a1f4b3c2d10012ab34d2",
    items: [{ name: "Vrátená časť", quantity: 1, price: 10, vatRate: 23 }],
    note: "Dobropis k objednávke",
  });

  assert.deepEqual(payload, {
    invoiceId: "6650a1f4b3c2d10012ab34d2",
    currency: "EUR",
    creditNoteNumber: "DP26001",
    items: [{ name: "Vrátená časť", quantity: 1, price: 10, vatRate: 23 }],
    issueDate: Date.parse("2026-12-28"),
    deliveryDate: Date.parse("2026-12-28"),
    dueDate: Date.parse("2027-01-11"),
    note: "Dobropis k objednávke",
    peppolHoldAutoSend: true,
  });
});

test("rejects missing source invoice IDs, empty items and invalid required dates", () => {
  const input = {
    document: { number: "DP26001", issueDate: "2026-12-28" },
    sourceInvoiceId: "not-an-object-id",
    items: [{ name: "Položka", quantity: 1, price: 10, vatRate: 0 }],
  };
  assert.throws(() => buildFakturujCreditNotePayload(input), /nie je synchronizovaná/);
  assert.throws(
    () => buildFakturujCreditNotePayload({ ...input, sourceInvoiceId: "6650a1f4b3c2d10012ab34d2", items: [] }),
    /aspoň jednu položku/,
  );
  assert.throws(
    () => buildFakturujCreditNotePayload({
      ...input,
      sourceInvoiceId: "6650a1f4b3c2d10012ab34d2",
      document: { number: "DP26001" },
    }),
    /Dátum vystavenia/,
  );
});
