const crypto = require("node:crypto");

function buildFakturujDocumentCreateIdempotencyKey({
  documentId,
  localCompanyId,
  remoteCompanyId,
  endpoint,
  payload,
}) {
  const requestFingerprint = JSON.stringify({
    documentId: String(documentId),
    localCompanyId: String(localCompanyId),
    remoteCompanyId: String(remoteCompanyId),
    endpoint: String(endpoint),
    payload,
  });
  const digest = crypto.createHash("sha256").update(requestFingerprint).digest("hex");
  return `document-create-${digest}`;
}

function buildFakturujPeppolSendIdempotencyKey({
  documentId,
  remoteCompanyId,
  remoteDocumentId,
  remoteInvoiceId,
}) {
  const remoteId = String(remoteDocumentId ?? remoteInvoiceId);
  const requestFingerprint = JSON.stringify({
    operation: "peppol-send",
    documentId: String(documentId),
    remoteCompanyId: String(remoteCompanyId),
    remoteInvoiceId: remoteId,
  });
  const digest = crypto.createHash("sha256").update(requestFingerprint).digest("hex");
  return `peppol-send-${digest}`;
}

module.exports = {
  buildFakturujDocumentCreateIdempotencyKey,
  buildFakturujPeppolSendIdempotencyKey,
};
