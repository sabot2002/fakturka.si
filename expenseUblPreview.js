const { XMLParser } = require("fast-xml-parser");

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === "object") return text(value["#text"]);
  return "";
}

function first(node, key) {
  return asArray(node?.[key])[0] || null;
}

function value(node, key) {
  return text(first(node, key));
}

function findDocument(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findDocument(child);
      if (found) return found;
    }
    return null;
  }
  for (const key of ["Invoice", "CreditNote"]) {
    if (node[key] && typeof node[key] === "object") {
      return { type: key, document: first(node, key) };
    }
  }
  for (const child of Object.values(node)) {
    const found = findDocument(child);
    if (found) return found;
  }
  return null;
}

function amount(node) {
  const number = Number(text(node));
  return Number.isFinite(number) ? number : null;
}

function partyInfo(partyContainer) {
  const party = first(partyContainer, "Party") || partyContainer || {};
  const legalEntity = first(party, "PartyLegalEntity") || {};
  const partyName = first(party, "PartyName") || {};
  const address = first(party, "PostalAddress") || {};
  const country = first(address, "Country") || {};
  const taxScheme = first(party, "PartyTaxScheme") || {};
  const registration = first(party, "PartyIdentification") || {};
  return {
    name: value(partyName, "Name")
      || value(legalEntity, "RegistrationName")
      || value(party, "Name"),
    registrationId: value(registration, "ID") || value(legalEntity, "CompanyID"),
    taxId: value(taxScheme, "CompanyID"),
    address: [
      value(address, "StreetName"),
      value(address, "BuildingNumber"),
      value(address, "PostalZone"),
      value(address, "CityName"),
      value(country, "IdentificationCode"),
    ].filter(Boolean).join(", "),
  };
}

function parseInvoiceLine(line, creditNote) {
  const item = first(line, "Item") || {};
  const quantityNode = first(line, creditNote ? "CreditedQuantity" : "InvoicedQuantity");
  const price = first(line, "Price") || {};
  const taxCategory = first(item, "ClassifiedTaxCategory") || {};
  return {
    name: value(item, "Name") || value(item, "Description") || "Položka",
    quantity: amount(quantityNode),
    unit: String(quantityNode?.["@_unitCode"] || ""),
    unitPrice: amount(first(price, "PriceAmount")),
    vatPercent: amount(first(taxCategory, "Percent")),
    total: amount(first(line, "LineExtensionAmount")),
  };
}

function parseExpenseUbl(xml) {
  if (typeof xml !== "string" || xml.trim() === "") {
    throw new Error("Peppol XML je prázdne.");
  }
  let parsed;
  try {
    parsed = parser.parse(xml);
  } catch (error) {
    throw new Error(`Peppol XML sa nepodarilo spracovať: ${error.message}`);
  }
  const found = findDocument(parsed);
  if (!found?.document) throw new Error("XML neobsahuje faktúru ani dobropis UBL.");
  const document = found.document;
  const isCreditNote = found.type === "CreditNote";
  const supplier = partyInfo(first(document, "AccountingSupplierParty"));
  const customer = partyInfo(first(document, "AccountingCustomerParty"));
  const totals = first(document, isCreditNote ? "LegalMonetaryTotal" : "LegalMonetaryTotal") || {};
  const taxTotal = first(document, "TaxTotal") || {};
  const taxSubtotals = asArray(taxTotal.TaxSubtotal).map((subtotal) => ({
    base: amount(first(subtotal, "TaxableAmount")),
    amount: amount(first(subtotal, "TaxAmount")),
    percent: amount(first(first(subtotal, "TaxCategory"), "Percent")),
  }));
  const currency = value(document, "DocumentCurrencyCode")
    || first(totals, "PayableAmount")?.["@_currencyID"]
    || "";

  return {
    type: found.type,
    number: value(document, "ID"),
    issueDate: value(document, "IssueDate"),
    dueDate: value(document, "DueDate"),
    currency,
    supplier,
    customer,
    items: asArray(document[isCreditNote ? "CreditNoteLine" : "InvoiceLine"])
      .map((line) => parseInvoiceLine(line, isCreditNote)),
    totals: {
      taxExclusive: amount(first(totals, "TaxExclusiveAmount")),
      taxInclusive: amount(first(totals, "TaxInclusiveAmount")),
      tax: amount(first(taxTotal, "TaxAmount")),
      payable: amount(first(totals, "PayableAmount")),
      taxSubtotals,
    },
  };
}

module.exports = { parseExpenseUbl };
