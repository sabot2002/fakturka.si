const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildFakturujDocumentCreateIdempotencyKey,
  buildFakturujPeppolSendIdempotencyKey,
} = require("../fakturujIdempotency");

const request = {
  documentId: "document-1",
  localCompanyId: "company-1",
  remoteCompanyId: "remote-company-1",
  endpoint: "/quotations",
  payload: {
    quotationNumber: "CP26002",
    items: [{ name: "Práca", quantity: 1, price: 100 }],
  },
};

test("reuses the same idempotency key only for the same document-create request", () => {
  const key = buildFakturujDocumentCreateIdempotencyKey(request);

  assert.equal(buildFakturujDocumentCreateIdempotencyKey(request), key);
  assert.match(key, /^document-create-[a-f0-9]{64}$/);
  assert.ok(key.length <= 200);
});

test("gives changed payloads and other documents distinct idempotency keys", () => {
  const key = buildFakturujDocumentCreateIdempotencyKey(request);
  assert.notEqual(
    buildFakturujDocumentCreateIdempotencyKey({
      ...request,
      payload: { ...request.payload, note: "Zmenený obsah" },
    }),
    key,
  );
  assert.notEqual(
    buildFakturujDocumentCreateIdempotencyKey({
      ...request,
      documentId: "document-2",
    }),
    key,
  );
});

test("builds a stable, document-scoped idempotency key for Peppol delivery", () => {
  const request = {
    documentId: "document-1",
    remoteCompanyId: "remote-company-1",
    remoteDocumentId: "invoice-1",
  };
  const key = buildFakturujPeppolSendIdempotencyKey(request);

  assert.equal(buildFakturujPeppolSendIdempotencyKey(request), key);
  assert.match(key, /^peppol-send-[a-f0-9]{64}$/);
  assert.notEqual(
    buildFakturujPeppolSendIdempotencyKey({ ...request, remoteDocumentId: "invoice-2" }),
    key,
  );
  assert.ok(key.length <= 200);
});
