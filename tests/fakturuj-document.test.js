const assert = require("node:assert/strict");
const test = require("node:test");
const { XMLParser, XMLValidator } = require("fast-xml-parser");
const {
  checkRemoteDocument,
  checkRemoteDocuments,
  fetchRemoteUbl,
  getRemoteCollection,
  sendRemoteInvoiceToPeppol,
} = require("../fakturujDocument");

const apiConfig = { url: "https://api.fakturuj.si/api/v2/", key: "test-key" };

test("checks remote document existence and treats only 404 as missing", async () => {
  const requests = [];
  const exists = await checkRemoteDocument(
    { docType: "VF", remoteId: "invoice/1" },
    apiConfig,
    async (url, options) => {
      requests.push({ url, options });
      return { data: { id: "invoice/1" } };
    },
  );
  assert.deepEqual(exists, { status: "exists" });
  assert.equal(
    requests[0].url,
    "https://api.fakturuj.si/api/v2/invoices/invoice%2F1",
  );
  assert.equal(requests[0].options.headers.Authorization, "Bearer test-key");

  const missing = await checkRemoteDocument(
    { docType: "CP", remoteId: "quotation-1" },
    apiConfig,
    async () => {
      const error = new Error("missing");
      error.response = { status: 404 };
      throw error;
    },
  );
  assert.deepEqual(missing, { status: "missing" });

  const unauthorized = await checkRemoteDocument(
    { docType: "CP", remoteId: "quotation-2" },
    apiConfig,
    async () => {
      const error = new Error("unauthorized");
      error.response = { status: 401 };
      throw error;
    },
  );
  assert.deepEqual(unauthorized, { status: "error", error: "HTTP 401" });
});

test("checks unsupported remote document types without making an API request", async () => {
  let requestCount = 0;
  const result = await checkRemoteDocument(
    { docType: "DDP", remoteId: "tax-document-1" },
    apiConfig,
    async () => { requestCount += 1; },
  );
  assert.deepEqual(result, { status: "unsupported" });
  assert.equal(requestCount, 0);
});

test("checks remote documents with bounded concurrency", async () => {
  let activeRequests = 0;
  let maximumConcurrentRequests = 0;
  const results = await checkRemoteDocuments(
    Array.from({ length: 9 }, (_, index) => ({
      docType: "PP",
      remoteId: `invoice-${index}`,
    })),
    apiConfig,
    async () => {
      activeRequests += 1;
      maximumConcurrentRequests = Math.max(maximumConcurrentRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, 5));
      activeRequests -= 1;
      return { data: {} };
    },
  );
  assert.equal(results.length, 9);
  assert.equal(results.every(({ status }) => status === "exists"), true);
  assert.equal(maximumConcurrentRequests, 4);
});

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

test("downloads a held credit note's Fakturuj XML before Peppol has been sent", async () => {
  const urls = [];
  const result = await fetchRemoteUbl(
    { docType: "DP", remoteId: "credit-note-1" },
    apiConfig,
    async (url) => {
      urls.push(url);
      if (url.endsWith("/peppol/xml")) {
        const error = new Error("not transmitted");
        error.response = { status: 404 };
        throw error;
      }
      return { data: Buffer.from("<CreditNote/>") };
    },
  );

  assert.deepEqual(urls, [
    "https://api.fakturuj.si/api/v2/credit-notes/credit-note-1/peppol/xml",
    "https://api.fakturuj.si/api/v2/credit-notes/credit-note-1/ubl",
  ]);
  assert.equal(result.source, "fakturuj-xml");
  assert.equal(result.buffer.toString(), "<CreditNote/>");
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

test("holds Peppol until customer send, then submits once with an idempotency key", async () => {
  const calls = [];
  const result = await sendRemoteInvoiceToPeppol(
    { id: "local-1", docType: "PP", remoteId: "invoice-1", number: "PP26001" },
    { ...apiConfig, fakturujCompanyId: "remote-company-1" },
    {
      async get(url, options) {
        calls.push({ method: "GET", url, options });
        if (url.endsWith("/peppol")) {
          return { data: { success: true, data: { transmitted: false, peppol: null } } };
        }
        return {
          data: {
            success: true,
            data: {
              enabled: true,
              registered: true,
              status: "active",
              sendingVerified: true,
              sendingEnabled: true,
              sendingPausedAt: null,
            },
          },
        };
      },
      async post(url, body, options) {
        calls.push({ method: "POST", url, body, options });
        return {
          data: {
            success: true,
            status: "sent",
            peppol: { status: "sent", fsReport: { state: "pending" } },
          },
        };
      },
    },
  );

  assert.equal(calls[0].url, "https://api.fakturuj.si/api/v2/invoices/invoice-1/peppol");
  assert.equal(calls[1].url, "https://api.fakturuj.si/api/v2/e-invoice/status");
  assert.deepEqual(calls[1].options.params, { companyId: "remote-company-1" });
  assert.equal(calls[2].method, "POST");
  assert.equal(calls[2].body, null);
  assert.match(calls[2].options.headers["Idempotency-Key"], /^peppol-send-/);
  assert.equal(result.status, "sent");
  assert.equal(result.fsReport.state, "pending");
  assert.equal(result.alreadyProcessed, false);
});

test("submits a synchronized credit note to the credit-note Peppol endpoint", async () => {
  const calls = [];
  await sendRemoteInvoiceToPeppol(
    { id: "local-dp-1", docType: "DP", remoteId: "credit-note-1", number: "DP26001" },
    { ...apiConfig, fakturujCompanyId: "remote-company-1" },
    {
      async get(url) {
        calls.push({ method: "GET", url });
        if (url.endsWith("/peppol")) {
          return { data: { data: { transmitted: false, peppol: null } } };
        }
        return {
          data: {
            data: {
              enabled: true,
              registered: true,
              status: "active",
              sendingVerified: true,
              sendingEnabled: true,
              sendingPausedAt: null,
            },
          },
        };
      },
      async post(url, body, options) {
        calls.push({ method: "POST", url, body, options });
        return { data: { status: "sent", peppol: { status: "sent" } } };
      },
    },
  );

  assert.equal(
    calls[0].url,
    "https://api.fakturuj.si/api/v2/credit-notes/credit-note-1/peppol",
  );
  assert.equal(calls[2].method, "POST");
  assert.match(calls[2].options.headers["Idempotency-Key"], /^peppol-send-/);
});

test("does not send Peppol if the company is not active and verified", async () => {
  const calls = [];
  const result = await sendRemoteInvoiceToPeppol(
    { id: "local-2", docType: "VF", remoteId: "invoice-2" },
    { ...apiConfig, fakturujCompanyId: "remote-company-1" },
    {
      async get(url) {
        calls.push(url);
        if (url.endsWith("/peppol")) {
          return { data: { data: { transmitted: false, peppol: null } } };
        }
        return { data: { data: { enabled: true, registered: true, status: "pending_verification" } } };
      },
      async post() {
        assert.fail("Peppol must not be sent before company verification");
      },
    },
  );

  assert.equal(result.status, "not-configured");
  assert.equal(result.statusReason, "company_not_ready");
  assert.equal(calls.length, 2);
});

test("does not submit a duplicate Peppol invoice that is already pending", async () => {
  let postCalled = false;
  const result = await sendRemoteInvoiceToPeppol(
    { id: "local-3", docType: "PP", remoteId: "invoice-3" },
    { ...apiConfig, fakturujCompanyId: "remote-company-1" },
    {
      async get(url) {
        if (url.endsWith("/peppol")) {
          return {
            data: {
              data: {
                transmitted: false,
                peppol: { status: "pending", fsReport: { state: "pending" } },
              },
            },
          };
        }
        assert.fail("Company readiness should not be checked for an existing submission");
      },
      async post() {
        postCalled = true;
      },
    },
  );

  assert.equal(postCalled, false);
  assert.equal(result.status, "pending");
  assert.equal(result.alreadyProcessed, true);
});
