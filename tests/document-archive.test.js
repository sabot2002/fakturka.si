const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDocumentArchive } = require("../documentArchive");

test("archives immutable artifacts by issue year and company with a content hash", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "document-archive-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createDocumentArchive({ directory });
  const document = {
    companyId: "company-1",
    issueDate: "2026-12-03",
    number: "INV/2026/001",
  };
  const firstBuffer = Buffer.from("<Invoice>first</Invoice>");
  const first = archive.archive({
    document,
    artifact: "peppol-ubl",
    extension: "xml",
    buffer: firstBuffer,
  });

  assert.equal(first.created, true);
  assert.equal(first.filePath.includes(path.join("2026", "company-1")), true);
  assert.equal(fs.readFileSync(first.filePath).equals(firstBuffer), true);
  assert.equal(archive.has({ document, artifact: "peppol-ubl" }), true);
  assert.equal(archive.archive({
    document,
    artifact: "peppol-ubl",
    extension: "xml",
    buffer: firstBuffer,
  }).created, false);

  const changed = archive.archive({
    document,
    artifact: "peppol-ubl",
    extension: "xml",
    buffer: Buffer.from("<Invoice>changed</Invoice>"),
  });
  assert.notEqual(changed.filePath, first.filePath);
  assert.equal(fs.readFileSync(first.filePath).equals(firstBuffer), true);
});
