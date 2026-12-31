const assert = require("node:assert/strict");
const test = require("node:test");
const { parseExpenseUbl } = require("../expenseUblPreview");

test("parses a namespaced Peppol invoice into preview data", () => {
  const xml = `<?xml version="1.0"?>
    <StandardBusinessDocument>
      <Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
        xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
        xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
        <cbc:ID>INV-2026-15</cbc:ID>
        <cbc:IssueDate>2026-12-31</cbc:IssueDate>
        <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
        <cac:AccountingSupplierParty>
          <cac:Party>
            <cac:PartyName><cbc:Name>Dodávateľ, s. r. o.</cbc:Name></cac:PartyName>
            <cac:PartyTaxScheme><cbc:CompanyID>SK1234567890</cbc:CompanyID></cac:PartyTaxScheme>
          </cac:Party>
        </cac:AccountingSupplierParty>
        <cac:AccountingCustomerParty>
          <cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>Odberateľ</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party>
        </cac:AccountingCustomerParty>
        <cac:InvoiceLine>
          <cbc:InvoicedQuantity unitCode="HUR">2</cbc:InvoicedQuantity>
          <cbc:LineExtensionAmount currencyID="EUR">40.00</cbc:LineExtensionAmount>
          <cac:Item>
            <cbc:Name>Servis</cbc:Name>
            <cac:ClassifiedTaxCategory><cbc:Percent>23</cbc:Percent></cac:ClassifiedTaxCategory>
          </cac:Item>
          <cac:Price><cbc:PriceAmount currencyID="EUR">20.00</cbc:PriceAmount></cac:Price>
        </cac:InvoiceLine>
        <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">9.20</cbc:TaxAmount></cac:TaxTotal>
        <cac:LegalMonetaryTotal>
          <cbc:TaxExclusiveAmount currencyID="EUR">40.00</cbc:TaxExclusiveAmount>
          <cbc:TaxInclusiveAmount currencyID="EUR">49.20</cbc:TaxInclusiveAmount>
          <cbc:PayableAmount currencyID="EUR">49.20</cbc:PayableAmount>
        </cac:LegalMonetaryTotal>
      </Invoice>
    </StandardBusinessDocument>`;

  assert.deepEqual(parseExpenseUbl(xml), {
    type: "Invoice",
    number: "INV-2026-15",
    issueDate: "2026-12-31",
    dueDate: "",
    currency: "EUR",
    supplier: {
      name: "Dodávateľ, s. r. o.",
      registrationId: "",
      taxId: "SK1234567890",
      address: "",
    },
    customer: {
      name: "Odberateľ",
      registrationId: "",
      taxId: "",
      address: "",
    },
    items: [{
      name: "Servis",
      quantity: 2,
      unit: "HUR",
      unitPrice: 20,
      vatPercent: 23,
      total: 40,
    }],
    totals: {
      taxExclusive: 40,
      taxInclusive: 49.2,
      tax: 9.2,
      payable: 49.2,
      taxSubtotals: [],
    },
  });
});

test("supports credit notes and rejects XML without an invoice document", () => {
  assert.equal(
    parseExpenseUbl("<CreditNote><ID>CN-1</ID><CreditNoteLine><CreditedQuantity>1</CreditedQuantity></CreditNoteLine></CreditNote>").type,
    "CreditNote",
  );
  assert.throws(() => parseExpenseUbl("<Envelope/>"), /neobsahuje faktúru ani dobropis/i);
  assert.throws(() => parseExpenseUbl(""), /prázdne/i);
});
