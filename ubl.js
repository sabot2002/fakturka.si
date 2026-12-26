const { isVatPayer } = require("./vatProfile");

function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&apos;",
  })[character]);
}

function amount(value) {
  if (value && typeof value === "object") value = value["#text"] || 0;
  const normalized = String(value ?? 0).replace(/\s/g, "").replace(/[^\d,.-]/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  const parsed = lastComma >= 0 && lastDot >= 0
    ? lastComma > lastDot
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "")
    : lastComma >= 0 ? normalized.replace(",", ".") : normalized;
  const number = Number(parsed);
  return Number.isFinite(number) ? number : 0;
}

function formatAmount(value) {
  return Number(value || 0).toFixed(2);
}

function partyXml(party = {}) {
  const address = party.address || "";
  const city = party.city || "";
  const postalZone = party.zip || "";
  const country = party.countryCode || "SK";
  const registrationId = party.ico || "";
  const vatId = party.icDph || "";

  return `<cac:Party>
    <cac:PartyName><cbc:Name>${escapeXml(party.name || "")}</cbc:Name></cac:PartyName>
    <cac:PostalAddress>
      <cbc:StreetName>${escapeXml(address)}</cbc:StreetName>
      <cbc:CityName>${escapeXml(city)}</cbc:CityName>
      <cbc:PostalZone>${escapeXml(postalZone)}</cbc:PostalZone>
      <cac:Country><cbc:IdentificationCode>${escapeXml(country)}</cbc:IdentificationCode></cac:Country>
    </cac:PostalAddress>
    ${vatId ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXml(vatId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : ""}
    ${registrationId ? `<cac:PartyLegalEntity><cbc:RegistrationName>${escapeXml(party.name || "")}</cbc:RegistrationName><cbc:CompanyID>${escapeXml(registrationId)}</cbc:CompanyID></cac:PartyLegalEntity>` : `<cac:PartyLegalEntity><cbc:RegistrationName>${escapeXml(party.name || "")}</cbc:RegistrationName></cac:PartyLegalEntity>`}
  </cac:Party>`;
}

function generatePaymentUbl(doc) {
  const vatPayer = isVatPayer(doc.companySnapshot);
  const items = doc.items?.item || [];
  const normalizedItems = (Array.isArray(items) ? items : [items]).filter(Boolean);
  const lines = normalizedItems.map((item, index) => {
    const quantity = Number(item.quantity) || 1;
    const price = amount(item.price);
    const discount = Number(item.discount) || 0;
    const rate = vatPayer ? Math.max(0, Number(item.vat) || 0) : 0;
    const net = !vatPayer && item.total !== undefined
      ? amount(item.total)
      : Math.round(quantity * price * (1 - discount / 100) * 100) / 100;
    const tax = !vatPayer
      ? 0
      : item.vatAmount === undefined
        ? Math.round(net * rate) / 100
        : amount(item.vatAmount);
    return {
      id: index + 1,
      description: item.description || "Prijatá platba",
      quantity,
      net,
      tax,
      rate,
    };
  });

  const taxCategoryId = (rate) => vatPayer ? (rate > 0 ? "S" : "Z") : "E";
  const taxGroups = new Map();
  for (const line of lines) {
    const key = `${line.rate}|${taxCategoryId(line.rate)}`;
    const group = taxGroups.get(key) || { rate: line.rate, net: 0, tax: 0 };
    group.net += line.net;
    group.tax += line.tax;
    taxGroups.set(key, group);
  }

  const subtotal = lines.reduce((total, line) => total + line.net, 0);
  const taxTotal = lines.reduce((total, line) => total + line.tax, 0);
  const payable = amount(doc.summary?.grandTotal);
  const paymentDate = doc.paymentDate || doc.deliveryDate || doc.issueDate;
  const currency = escapeXml(doc.currency || "EUR");

  const taxSubtotals = [...taxGroups.values()].map((group) => {
    const categoryId = taxCategoryId(group.rate);
    const exemptionReason = categoryId === "E"
      ? `<cbc:TaxExemptionReason>Dodávateľ nie je platiteľom DPH.</cbc:TaxExemptionReason>`
      : "";
    return `<cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${currency}">${formatAmount(group.net)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${currency}">${formatAmount(group.tax)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>${categoryId}</cbc:ID>
        <cbc:Percent>${formatAmount(group.rate)}</cbc:Percent>
        ${exemptionReason}
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`;
  }).join("");

  const invoiceLines = lines.map((line) => {
    const categoryId = taxCategoryId(line.rate);
    const exemptionReason = categoryId === "E"
      ? `<cbc:TaxExemptionReason>Dodávateľ nie je platiteľom DPH.</cbc:TaxExemptionReason>`
      : "";
    return `<cac:InvoiceLine>
      <cbc:ID>${line.id}</cbc:ID>
      <cbc:InvoicedQuantity unitCode="C62">${line.quantity}</cbc:InvoicedQuantity>
      <cbc:LineExtensionAmount currencyID="${currency}">${formatAmount(line.net)}</cbc:LineExtensionAmount>
      <cac:Item>
        <cbc:Name>${escapeXml(line.description)}</cbc:Name>
        <cac:ClassifiedTaxCategory>
          <cbc:ID>${categoryId}</cbc:ID>
          <cbc:Percent>${formatAmount(line.rate)}</cbc:Percent>
          ${exemptionReason}
          <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
        </cac:ClassifiedTaxCategory>
      </cac:Item>
      <cac:Price><cbc:PriceAmount currencyID="${currency}">${formatAmount(line.net / line.quantity)}</cbc:PriceAmount></cac:Price>
    </cac:InvoiceLine>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:ID>${escapeXml(doc.number)}</cbc:ID>
  <cbc:IssueDate>${escapeXml(doc.issueDate)}</cbc:IssueDate>
  <cbc:InvoiceTypeCode>386</cbc:InvoiceTypeCode>
  <cbc:Note>Daňový doklad k prijatej platbe k zálohovej faktúre ${escapeXml(doc.advanceInvoiceNumber || "")}</cbc:Note>
  <cbc:TaxPointDate>${escapeXml(paymentDate)}</cbc:TaxPointDate>
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  <cac:BillingReference>
    <cac:InvoiceDocumentReference>
      <cbc:ID>${escapeXml(doc.advanceInvoiceNumber || "")}</cbc:ID>
    </cac:InvoiceDocumentReference>
  </cac:BillingReference>
  <cac:AccountingSupplierParty>${partyXml(doc.companySnapshot)}</cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>${partyXml(doc.clientSnapshot)}</cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currency}">${formatAmount(taxTotal)}</cbc:TaxAmount>
    ${taxSubtotals}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currency}">${formatAmount(subtotal)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${currency}">${formatAmount(subtotal)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currency}">${formatAmount(subtotal + taxTotal)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${currency}">${formatAmount(payable)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  ${invoiceLines}
</Invoice>`;
}

module.exports = { generatePaymentUbl };
