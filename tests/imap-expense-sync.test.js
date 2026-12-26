const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createExpenseArchive } = require("../expenseArchive");
const { syncImapAttachments } = require("../imapExpenseSync");

function makeMimeMessage() {
  const pdf = Buffer.from("%PDF-1.4\nexpense\n");
  const boundary = "expense-test-boundary";
  const message = [
    "From: supplier@example.test",
    "To: expenses@example.test",
    "Subject: Invoice A-100",
    "Message-ID: <expense-100@example.test>",
    "Date: Fri, 25 Dec 2026 12:00:00 +0100",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Invoice attached.",
    `--${boundary}`,
    'Content-Type: application/pdf; name="invoice.pdf"',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    pdf.toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
  return Buffer.from(message);
}

test("archives email attachments idempotently without changing mailbox flags", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "imap-expenses-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = createExpenseArchive({ directory });
  const rawMessage = makeMimeMessage();
  const saved = [];
  const progress = [];
  const client = {
    usable: false,
    mailbox: null,
    async connect() {
      this.usable = true;
    },
    async getMailboxLock(name) {
      assert.equal(name, "INBOX");
      this.mailbox = { uidNext: 2, uidValidity: 42n };
      return { release() {} };
    },
    async fetchAll(range, query, options) {
      assert.equal(range, "1:1");
      assert.equal(query.source, undefined);
      assert.deepEqual(options, { uid: true });
      return [{
        uid: 1,
        size: rawMessage.length,
        internalDate: new Date("2026-12-25T11:00:00.000Z"),
        envelope: { messageId: "<expense-100@example.test>" },
      }];
    },
    async fetchOne(uid, query, options) {
      assert.equal(uid, "1");
      assert.deepEqual(options, { uid: true });
      assert.ok(query.source);
      return { uid: 1, source: rawMessage };
    },
    async logout() {
      this.usable = false;
    },
  };
  const store = {
    async getSyncState() {
      return {};
    },
    async addEmailAttachment(input) {
      saved.push(input);
      return { created: true };
    },
    async updateImapProgress(...args) {
      progress.push(args);
    },
    async setChannelSyncResult() {},
  };

  const result = await syncImapAttachments({
    companyId: "firm-1",
    settings: {
      imapEnabled: true,
      imapHost: "imap.example.test",
      imapPort: 993,
      imapEncryption: "TLS",
      imapUser: "expenses@example.test",
      imapPass: "encrypted",
    },
    decryptPassword: (value) => value,
    store,
    archive,
    clientFactory: () => client,
  });

  assert.equal(result.count, 1);
  assert.equal(result.messages, 1);
  assert.equal(saved[0].filename, "invoice.pdf");
  assert.equal(saved[0].email.subject, "Invoice A-100");
  assert.equal(saved[0].file.contentType, "application/pdf");
  assert.equal(progress.at(-1)[2], 1);
  assert.equal(client.usable, false);
});
