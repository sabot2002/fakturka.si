const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const yazl = require("yazl");
const { createExpenseArchive, detectFileType, safeFileName } = require("../expenseArchive");
const { fetchAllExpenses, normalizeExpense, syncFakturujExpenses } = require("../fakturujExpenses");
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
  const xml = Buffer.from('<?xml version="1.0"?><Invoice/>');
  const first = archive.archiveBuffer({ companyId: "firm/one", buffer: pdf });
  const second = archive.archiveBuffer({ companyId: "firm/one", buffer: pdf });
  const xmlFile = archive.archiveBuffer({ companyId: "firm/one", buffer: xml });

  assert.equal(first.contentType, "application/pdf");
  assert.equal(xmlFile.contentType, "application/xml");
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(fs.readFileSync(archive.resolveArchivePath(first.relativePath)).toString(), pdf.toString());
  assert.equal(fs.readFileSync(archive.resolveArchivePath(xmlFile.relativePath)).toString(), xml.toString());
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

test("archives original XML and ZIP for received Peppol expenses", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peppol-expenses-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createExpenseArchive({ directory });
  const stored = [];
  const calls = [];
  const expense = {
    _id: "0123456789abcdef01234567",
    source: "PEPPOL",
    supplierInvoiceNumber: "INV-2026-10",
    price: 24,
  };
  const apiConfig = {
    url: "https://api.example.test/api/v2/",
    key: "server-secret",
    fakturujCompanyId: "remote-company",
  };
  const result = await syncFakturujExpenses({
    companyId: "local-firm",
    apiConfig,
    archive,
    store: {
      async upsertRemoteExpenses() {},
      async hasRemoteAttachment() { return false; },
      async addRemoteAttachment(input) { stored.push(input); },
      async setChannelSyncResult() {},
    },
    request: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/expenses")) {
        return { data: { success: true, totalCount: 1, data: [expense] } };
      }
      if (url.endsWith("/peppol/xml")) {
        return { data: Buffer.from('<?xml version="1.0"?><Invoice/>') };
      }
      if (url.endsWith("/peppol/zip")) {
        return { data: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  assert.equal(result.archivedPeppol, 1);
  assert.deepEqual(stored.map((attachment) => attachment.sourceType), ["PEPPOL_XML", "PEPPOL_ZIP"]);
  assert.deepEqual(stored.map((attachment) => attachment.filename), ["INV-2026-10.xml", "INV-2026-10.zip"]);
  assert.equal(calls[1].options.responseType, "arraybuffer");
  assert.equal(calls[2].options.responseType, "arraybuffer");
});

test("archives PDFs embedded in the Peppol ZIP as selectable attachments", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peppol-pdf-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createExpenseArchive({ directory });
  const zip = new yazl.ZipFile();
  const zipChunks = [];
  const zipBufferPromise = new Promise((resolve, reject) => {
    zip.outputStream.on("data", (chunk) => zipChunks.push(chunk));
    zip.outputStream.on("error", reject);
    zip.outputStream.on("end", () => resolve(Buffer.concat(zipChunks)));
  });
  const pdf = Buffer.from("%PDF-1.4\nsupplier invoice\n");
  zip.addBuffer(pdf, "supplier-files/invoice.pdf");
  zip.addBuffer(Buffer.from("<manifest/>"), "manifest.xml");
  zip.end();
  const peppolZip = await zipBufferPromise;
  const stored = [];
  const expenseId = "0123456789abcdef01234567";

  const result = await syncFakturujExpenses({
    companyId: "local-firm",
    apiConfig: {
      url: "https://api.example.test/api/v2",
      key: "server-secret",
      fakturujCompanyId: "remote-company",
    },
    archive,
    store: {
      async upsertRemoteExpenses() {},
      async hasRemoteAttachment(_companyId, _remoteId, sourceType) {
        return stored.some((attachment) => attachment.sourceType === sourceType);
      },
      async addRemoteAttachment(input) { stored.push(input); },
      async setChannelSyncResult() {},
    },
    request: async (url) => {
      if (url.endsWith("/expenses")) {
        return {
          data: {
            success: true,
            totalCount: 1,
            data: [{ _id: expenseId, source: "PEPPOL", supplierInvoiceNumber: "INV-1" }],
          },
        };
      }
      if (url.endsWith("/peppol/xml")) return { data: Buffer.from("<Invoice/>") };
      if (url.endsWith("/peppol/zip")) return { data: peppolZip };
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const pdfAttachment = stored.find((attachment) => attachment.sourceType === "PEPPOL_ATTACHMENT");
  assert.ok(pdfAttachment);
  assert.equal(pdfAttachment.filename, "invoice.pdf");
  assert.equal(fs.readFileSync(archive.resolveArchivePath(pdfAttachment.file.relativePath)).toString(), pdf.toString());
  assert.equal(result.warnings.length, 0);
});

test("adds missing Peppol XML without downloading an already archived ZIP again", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peppol-existing-zip-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createExpenseArchive({ directory });
  const stored = [];
  const calls = [];
  const expenseId = "0123456789abcdef01234567";
  await syncFakturujExpenses({
    companyId: "local-firm",
    apiConfig: {
      url: "https://api.example.test/api/v2",
      key: "server-secret",
      fakturujCompanyId: "remote-company",
    },
    archive,
    store: {
      async upsertRemoteExpenses() {},
      async hasRemoteAttachment(companyId, remoteId, sourceType) {
        return sourceType === "PEPPOL_ZIP";
      },
      async addRemoteAttachment(input) { stored.push(input); },
      async setChannelSyncResult() {},
    },
    request: async (url) => {
      calls.push(url);
      if (url.endsWith("/expenses")) {
        return {
          data: {
            success: true,
            totalCount: 1,
            data: [{ _id: expenseId, source: "PEPPOL", expenseNumber: "NAKL26001" }],
          },
        };
      }
      if (url.endsWith("/peppol/xml")) return { data: Buffer.from("<Invoice/>") };
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  assert.deepEqual(stored.map((attachment) => attachment.sourceType), ["PEPPOL_XML"]);
  assert.equal(calls.some((url) => url.endsWith("/peppol/zip")), false);
});
