const assert = require("node:assert/strict");
const test = require("node:test");
const {
  getVatStatusNote,
  isLegacyNonVatNote,
  isVatPayer,
  isVatPayerType,
  normalizeCompanyVatSettings,
  canIssueAdvancePaymentTaxDocument,
  shouldAutomaticallyIssueAdvancePaymentTaxDocument,
} = require("../vatProfile");

test("distinguishes VAT payer from non-payer registration under sections 7 and 7a", () => {
  assert.equal(isVatPayerType("VAT_PAYER"), true);
  assert.equal(isVatPayer({ vatPayerType: "VAT_PAYER", icDph: "SK123" }), true);
  for (const vatPayerType of ["NON_VAT_PAYER", "SECTION_7", "SECTION_7A", "SECTION_7_AND_7A"]) {
    assert.equal(isVatPayer({ vatPayerType, icDph: "SK123" }), false);
  }
});

test("allows advance-payment tax documents only for VAT payers", () => {
  assert.equal(canIssueAdvancePaymentTaxDocument({ vatPayerType: "VAT_PAYER" }), true);
  for (const vatPayerType of ["NON_VAT_PAYER", "SECTION_7", "SECTION_7A", "SECTION_7_AND_7A"]) {
    assert.equal(canIssueAdvancePaymentTaxDocument({ vatPayerType, icDph: "SK123" }), false);
  }
});

test("automatically issues advance-payment tax documents only when enabled for a VAT payer", () => {
  assert.equal(shouldAutomaticallyIssueAdvancePaymentTaxDocument({ vatPayerType: "VAT_PAYER" }), false);
  assert.equal(
    shouldAutomaticallyIssueAdvancePaymentTaxDocument(
      { vatPayerType: "VAT_PAYER" },
      { autoIssueAdvancePaymentTaxDocument: true },
    ),
    true,
  );
  assert.equal(
    shouldAutomaticallyIssueAdvancePaymentTaxDocument(
      { vatPayerType: "NON_VAT_PAYER" },
      { autoIssueAdvancePaymentTaxDocument: true, generateTaxDocumentsForNonVat: true },
    ),
    false,
  );
});

test("keeps the IČ DPH fallback only for legacy companies without an explicit status", () => {
  assert.equal(isVatPayer({ icDph: "SK123" }), true);
  assert.equal(isVatPayer({ icDph: "" }), false);
});

test("provides status text only for non-payer profiles and recognizes old default wording", () => {
  assert.equal(getVatStatusNote({ vatPayerType: "VAT_PAYER" }), "");
  assert.equal(getVatStatusNote({ vatPayerType: "NON_VAT_PAYER" }), "Nie sme platiteľom DPH.");
  assert.equal(isLegacyNonVatNote("Nie sme platcami DPH."), true);
  assert.equal(isLegacyNonVatNote("Vlastná poznámka"), false);
});

test("validates and normalizes company VAT settings", () => {
  assert.match(normalizeCompanyVatSettings({}).error, /DPH status/);
  assert.match(normalizeCompanyVatSettings({ vatPayerType: "VAT_PAYER" }).error, /IČ DPH/);
  assert.match(
    normalizeCompanyVatSettings({ vatPayerType: "VAT_PAYER", icDph: "SK123" }).error,
    /zdaňovacie obdobie/,
  );
  assert.match(
    normalizeCompanyVatSettings({ vatPayerType: "VAT_PAYER", icDph: "SK123", vatTaxPeriod: "YEARLY" }).error,
    /zdaňovacie obdobie/i,
  );
  assert.deepEqual(
    normalizeCompanyVatSettings({
      name: "Firma",
      vatPayerType: "vat_payer",
      icDph: "SK123",
      vatTaxPeriod: "monthly",
    }),
    {
      company: {
        name: "Firma",
        vatPayerType: "VAT_PAYER",
        icDph: "SK123",
        vatTaxPeriod: "MONTHLY",
      },
    },
  );
  assert.equal(
    normalizeCompanyVatSettings({ vatPayerType: "SECTION_7", icDph: "SK123", vatTaxPeriod: "QUARTERLY" })
      .company.vatTaxPeriod,
    null,
  );
});
