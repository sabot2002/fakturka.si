const VAT_PAYER_TYPES = Object.freeze([
  "NON_VAT_PAYER",
  "VAT_PAYER",
  "SECTION_7",
  "SECTION_7A",
  "SECTION_7_AND_7A",
]);

const LEGACY_NON_VAT_NOTES = new Set([
  "nie sme platca dph",
  "nie sme platcami dph",
  "nie sme platiteľ dph",
  "nie sme platiteľom dph",
]);

function isVatPayerType(value) {
  return VAT_PAYER_TYPES.includes(String(value || "").toUpperCase());
}

function normalizeCompanyVatSettings(company) {
  const vatPayerType = String(company.vatPayerType || "").trim().toUpperCase();
  if (!isVatPayerType(vatPayerType)) {
    return { error: "Vyberte DPH status firmy." };
  }
  if (vatPayerType !== "NON_VAT_PAYER" && !String(company.icDph || "").trim()) {
    return { error: "Pri platiteľovi a registrácii podľa § 7/§ 7a vyplňte IČ DPH." };
  }
  const vatTaxPeriod = String(company.vatTaxPeriod || "").trim().toUpperCase();
  if (vatTaxPeriod && !["MONTHLY", "QUARTERLY"].includes(vatTaxPeriod)) {
    return { error: "Zdaňovacie obdobie DPH musí byť mesačné alebo štvrťročné." };
  }
  if (vatPayerType === "VAT_PAYER" && !vatTaxPeriod) {
    return { error: "Pri platiteľovi DPH vyberte mesačné alebo štvrťročné zdaňovacie obdobie." };
  }
  return {
    company: {
      ...company,
      vatPayerType,
      vatTaxPeriod: vatPayerType === "VAT_PAYER" ? vatTaxPeriod || null : null,
    },
  };
}

function isVatPayer(company = {}) {
  const status = String(company.vatPayerType || "").toUpperCase();
  if (isVatPayerType(status)) return status === "VAT_PAYER";
  return Boolean(String(company.icDph || "").trim());
}

function canIssueAdvancePaymentTaxDocument(company = {}) {
  return isVatPayer(company);
}

function shouldAutomaticallyIssueAdvancePaymentTaxDocument(company = {}, companySettings = {}) {
  return canIssueAdvancePaymentTaxDocument(company)
    && companySettings.autoIssueAdvancePaymentTaxDocument === true;
}

function getVatStatusNote(company = {}) {
  switch (String(company.vatPayerType || "").toUpperCase()) {
    case "NON_VAT_PAYER":
      return "Nie sme platiteľom DPH.";
    case "SECTION_7":
      return "Osoba registrovaná podľa § 7 zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    case "SECTION_7A":
      return "Osoba registrovaná podľa § 7a zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    case "SECTION_7_AND_7A":
      return "Osoba registrovaná podľa § 7 a § 7a zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    default:
      return "";
  }
}

function isLegacyNonVatNote(value) {
  return LEGACY_NON_VAT_NOTES.has(String(value || "").trim().toLowerCase().replace(/\.$/, ""));
}

module.exports = {
  VAT_PAYER_TYPES,
  canIssueAdvancePaymentTaxDocument,
  getVatStatusNote,
  isLegacyNonVatNote,
  isVatPayer,
  isVatPayerType,
  normalizeCompanyVatSettings,
  shouldAutomaticallyIssueAdvancePaymentTaxDocument,
};
