const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { hasLinkedChildDocument } = require("../documentRelations");

test("detects linked documents in root and year archive folders", (t) => {
  const documentsDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "document-relations-"));
  t.after(() => fs.rmSync(documentsDirectory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(documentsDirectory, "2026"));
  fs.writeFileSync(
    path.join(documentsDirectory, "2026", "advance.xml"),
    "<document><docType>ZP</docType><parentDocument>company-1_CP26001</parentDocument></document>",
  );
  fs.writeFileSync(
    path.join(documentsDirectory, "invoice.xml"),
    "<document><docType>PP</docType><parentDocument>company-1_CP26002</parentDocument></document>",
  );

  assert.equal(
    hasLinkedChildDocument(documentsDirectory, "company-1_CP26001"),
    true,
  );
  assert.equal(
    hasLinkedChildDocument(documentsDirectory, "company-1_CP26002"),
    true,
  );
  assert.equal(
    hasLinkedChildDocument(documentsDirectory, "company-1_CP26003"),
    false,
  );
});

test("reports no linked documents when the archive does not exist", () => {
  assert.equal(
    hasLinkedChildDocument(path.join(os.tmpdir(), "missing-document-archive"), "company_CP1"),
    false,
  );
});
