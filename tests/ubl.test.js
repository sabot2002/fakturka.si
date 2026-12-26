const assert = require("node:assert/strict");
const test = require("node:test");
const { XMLParser } = require("fast-xml-parser");
const { generatePaymentUbl } = require("../ubl");

const parser = new XMLParser();

function makeDocument(companySnapshot) {
  return {
    number: "DDP26001",
    issueDate: "2026-12-03",
    paymentDate: "2026-12-02",
    advanceInvoiceNumber: "ZP26001",
    companySnapshot,
    clientSnapshot: {
      name: "Odberateľ & syn",
      address: "Hlavná 1",
      city: "Bratislava",
      zip: "81101",
    },
    items: {
      item: [{
        description: "Prijatá platba <záloha>",
        quantity: "1",
        price: "81.30",
        vat: "23",
        vatAmount: "18.70",
        total: "100.00 €",
      }],
    },
    summary: { grandTotal: "100.00 €" },
  };
}

test("generates UBL with payment tax point, advance reference, and VAT totals", () => {
  const xml = generatePaymentUbl(makeDocument({
    name: "Dodávateľ & partner",
    address: "Ulica 1",
    city: "Žilina",
    zip: "01001",
    ico: "12345678",
    icDph: "SK1234567890",
  }));
  const invoice = parser.parse(xml).Invoice;

  assert.equal(invoice["cbc:UBLVersionID"], 2.1);
  assert.equal(invoice["cbc:InvoiceTypeCode"], 386);
  assert.equal(invoice["cbc:TaxPointDate"], "2026-12-02");
  assert.equal(invoice["cac:BillingReference"]["cac:InvoiceDocumentReference"]["cbc:ID"], "ZP26001");
  assert.equal(invoice["cac:TaxTotal"]["cbc:TaxAmount"], 18.7);
  assert.equal(invoice["cac:LegalMonetaryTotal"]["cbc:PayableAmount"], 100);
  assert.equal(invoice["cac:InvoiceLine"]["cac:Item"]["cbc:Name"], "Prijatá platba <záloha>");
});

test("marks a non-VAT-payer DDP as exempt without adding VAT", () => {
  const xml = generatePaymentUbl(makeDocument({ name: "Dodávateľ", address: "Ulica 1" }));
  const invoice = parser.parse(xml).Invoice;
  const taxCategory = invoice["cac:TaxTotal"]["cac:TaxSubtotal"]["cac:TaxCategory"];

  assert.equal(invoice["cac:TaxTotal"]["cbc:TaxAmount"], 0);
  assert.equal(invoice["cac:LegalMonetaryTotal"]["cbc:TaxInclusiveAmount"], 100);
  assert.equal(taxCategory["cbc:ID"], "E");
  assert.equal(taxCategory["cbc:TaxExemptionReason"], "Dodávateľ nie je platiteľom DPH.");
});

test("keeps separate UBL tax subtotals for multiple VAT rates", () => {
  const doc = makeDocument({
    name: "Dodávateľ",
    address: "Ulica 1",
    icDph: "SK1234567890",
  });
  doc.items.item = [
    { description: "Služba A", quantity: 1, price: 100, vat: 23, vatAmount: 23, total: "123.00 €" },
    { description: "Služba B", quantity: 1, price: 100, vat: 10, vatAmount: 10, total: "110.00 €" },
  ];
  doc.summary.grandTotal = "233.00 €";
  const invoice = parser.parse(generatePaymentUbl(doc)).Invoice;
  const subtotals = invoice["cac:TaxTotal"]["cac:TaxSubtotal"];

  assert.equal(subtotals.length, 2);
  assert.deepEqual(subtotals.map((subtotal) => subtotal["cac:TaxCategory"]["cbc:Percent"]), [23, 10]);
  assert.deepEqual(subtotals.map((subtotal) => subtotal["cbc:TaxAmount"]), [23, 10]);
});
