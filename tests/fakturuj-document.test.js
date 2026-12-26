const assert = require("node:assert/strict");
const test = require("node:test");
const { XMLParser, XMLValidator } = require("fast-xml-parser");
const { fetchRemoteUbl, getRemoteCollection } = require("../fakturujDocument");

const apiConfig = { url: "https://api.fakturuj.si/api/v2/", key: "test-key" };

test("downloads PP Peppol UBL from the Fakturuj.si invoice endpoint", async () => {
  const requests = [];
  const result = await fetchRemoteUbl(
    { docType: "PP", remoteId: "invoice-1" },
    apiConfig,
    async (url, options) => {
      requests.push({ url, options });
      return { data: Buffer.from("<Invoice/>") };
    },
  );

  assert.equal(getRemoteCollection({ docType: "PP" }), "invoices");
  assert.equal(requests[0].url, "https://api.fakturuj.si/api/v2/invoices/invoice-1/peppol/xml");
  assert.equal(requests[0].options.headers.Authorization, "Bearer test-key");
  assert.equal(result.source, "peppol");
  assert.equal(result.buffer.toString(), "<Invoice/>");
});

test("falls back to generic Fakturuj.si XML only when Peppol XML is unavailable", async () => {
  const urls = [];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <Invoice xmlns="http://isdoc.cz/namespace/2013">
      <DocumentType>4</DocumentType>
      <ID>PP26001</ID>
      <AccountingSupplierParty />
      <AccountingCustomerParty />
      <InvoiceLines />
      <TaxTotal />
      <LegalMonetaryTotal />
    </Invoice>`;
  const result = await fetchRemoteUbl(
    { docType: "PP", remoteId: "invoice-2" },
    apiConfig,
    async (url) => {
      urls.push(url);
      if (url.endsWith("/peppol/xml")) {
        const error = new Error("not handed off");
        error.response = { status: 404 };
        throw error;
      }
      return { data: Buffer.from(xml) };
    },
  );

  assert.deepEqual(urls, [
    "https://api.fakturuj.si/api/v2/invoices/invoice-2/peppol/xml",
    "https://api.fakturuj.si/api/v2/invoices/invoice-2/ubl",
  ]);
  assert.equal(result.source, "fakturuj-xml");
  assert.equal(result.artifact, "fakturuj-xml");
  assert.equal(XMLValidator.validate(result.buffer.toString()), true);
  const invoice = new XMLParser({ ignoreAttributes: false, ignoreDeclaration: true })
    .parse(result.buffer.toString())
    .Invoice;
  assert.equal(invoice.ID, "PP26001");
  for (const field of [
    "AccountingSupplierParty",
    "AccountingCustomerParty",
    "InvoiceLines",
    "TaxTotal",
    "LegalMonetaryTotal",
  ]) {
    assert.ok(Object.hasOwn(invoice, field), `Expected ISDOC field ${field}`);
  }
});

test("preserves Fakturuj XML fallback for quotations when Peppol XML is unavailable", async () => {
  const urls = [];
  await fetchRemoteUbl(
    { docType: "CP", remoteId: "quotation-1" },
    apiConfig,
    async (url) => {
      urls.push(url);
      if (url.endsWith("/peppol/xml")) {
        const error = new Error("not handed off");
        error.response = { status: 404 };
        throw error;
      }
      return { data: Buffer.from("<QuotationUBL/>") };
    },
  );

  assert.deepEqual(urls, [
    "https://api.fakturuj.si/api/v2/quotations/quotation-1/peppol/xml",
    "https://api.fakturuj.si/api/v2/quotations/quotation-1/ubl",
  ]);
});

test("does not hide non-404 Peppol API failures with a generic XML fallback", async () => {
  let requestCount = 0;
  await assert.rejects(
    fetchRemoteUbl(
      { docType: "PP", remoteId: "invoice-3" },
      apiConfig,
      async () => {
        requestCount += 1;
        const error = new Error("unauthorized");
        error.response = { status: 401 };
        throw error;
      },
    ),
    /unauthorized/,
  );
  assert.equal(requestCount, 1);
});
