const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createExpenseArchive, detectFileType, safeFileName } = require("../expenseArchive");
const { fetchAllExpenses, normalizeExpense } = require("../fakturujExpenses");
const { getImapSettings, validateImapSettings } = require("../imapSettings");

test("builds secure per-company IMAP settings and rejects incomplete credentials", () => {
  const settings = {
    imapEnabled: true,
    imapHost: "imap.example.test",
    imapPort: "993",
    imapEncryption: "TLS",
    imapUser: "user@example.test",
    imapPass: "encrypted",
  };
  validateImapSettings(settings);
  assert.deepEqual(getImapSettings(settings, (value) => `decrypted:${value}`), {
    host: "imap.example.test",
    port: 993,
    secure: true,
    auth: { user: "user@example.test", pass: "decrypted:encrypted" },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    maxLiteralSize: 25 * 1024 * 1024,
    maxResponseSize: 30 * 1024 * 1024,
    tls: { rejectUnauthorized: true },
  });

  assert.throws(
    () => getImapSettings({ ...settings, imapPass: "********" }),
    /doplňte IMAP server/i,
  );
  assert.throws(
    () => validateImapSettings({ ...settings, imapEncryption: "NONE" }),
    /TLS alebo STARTTLS/,
  );
});

test("requires STARTTLS rather than sending credentials over cleartext", () => {
  const options = getImapSettings({
    imapEnabled: true,
    imapHost: "imap.example.test",
    imapPort: "143",
    imapEncryption: "STARTTLS",
    imapUser: "user@example.test",
    imapPass: "secret",
  });

  assert.equal(options.secure, false);
  assert.equal(options.doSTARTTLS, true);
});

test("archives only files whose bytes match a supported document type", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "expense-archive-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createExpenseArchive({ directory });
  const pdf = Buffer.from("%PDF-1.4\ninvoice\n");
  const first = archive.archiveBuffer({ companyId: "firm/one", buffer: pdf });
  const second = archive.archiveBuffer({ companyId: "firm/one", buffer: pdf });

  assert.equal(first.contentType, "application/pdf");
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(fs.readFileSync(archive.resolveArchivePath(first.relativePath)).toString(), pdf.toString());
  assert.throws(() => archive.archiveBuffer({ companyId: "firm/one", buffer: Buffer.from("not a PDF") }), /nepodporovaný/);
  assert.equal(safeFileName("../../doklad\r\n.pdf"), "doklad__.pdf");
  assert.equal(detectFileType(Buffer.from([0xff, 0xd8, 0xff])).extension, "jpg");
});

test("fetches every Fakturuj expense page using the configured company ID", async () => {
  const calls = [];
  const pages = [
    { success: true, totalCount: 2, data: [{ _id: "0123456789abcdef01234567", price: 12.3, source: "EMAIL" }] },
    { success: true, totalCount: 2, data: [{ _id: "abcdef0123456789abcdef01", issueDate: "2026-12-01T00:00:00.000Z" }] },
  ];
  const expenses = await fetchAllExpenses({
    companyId: "local-firm",
    apiConfig: {
      url: "https://api.example.test/api/v2/",
      key: "server-secret",
      fakturujCompanyId: "remote-company",
    },
    request: async (url, options) => {
      calls.push({ url, options });
      return { data: pages[calls.length - 1] };
    },
  });

  assert.equal(expenses.length, 2);
  assert.equal(expenses[0].companyId, "local-firm");
  assert.equal(expenses[0].price, 12.3);
  assert.equal(expenses[1].issueDate, Date.parse("2026-12-01T00:00:00.000Z"));
  assert.equal(calls[0].options.params.companyId, "remote-company");
  assert.equal(calls[0].options.params.limit, 100);
  assert.equal(calls[1].options.params.offset, 1);
});

test("rejects malformed API pages and remote expense IDs", async () => {
  await assert.rejects(
    fetchAllExpenses({
      companyId: "firm",
      apiConfig: { url: "https://api.example.test", key: "secret", fakturujCompanyId: "remote" },
      request: async () => ({ data: { success: true, data: {}, totalCount: 1 } }),
    }),
    /očakávaný formát/,
  );
  assert.throws(
    () => normalizeExpense({ _id: "../outside" }, "firm", new Date().toISOString()),
    /neplatným ID/,
  );
});
