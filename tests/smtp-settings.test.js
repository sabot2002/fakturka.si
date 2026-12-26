const assert = require("node:assert/strict");
const test = require("node:test");
const { getSmtpSettings } = require("../smtpSettings");

const companySettings = {
  smtpHost: "smtp.company.test",
  smtpPort: "587",
  smtpUser: "company@example.test",
  smtpPass: "encrypted-company-pass",
  accountantSmtpHost: "smtp.accountant.test",
  accountantSmtpPort: "465",
  accountantSmtpUser: "accountant@example.test",
  accountantSmtpPass: "encrypted-accountant-pass",
  accountantSmtpFrom: "billing@example.test",
};

test("selects the accountant SMTP account only when requested", () => {
  const config = getSmtpSettings(companySettings, true, (value) => `decrypted:${value}`);

  assert.deepEqual(config, {
    host: "smtp.accountant.test",
    port: "465",
    user: "accountant@example.test",
    pass: "decrypted:encrypted-accountant-pass",
    from: "billing@example.test",
  });
});

test("keeps the company SMTP account as the default", () => {
  const config = getSmtpSettings(companySettings, false, (value) => `decrypted:${value}`);

  assert.deepEqual(config, {
    host: "smtp.company.test",
    port: "587",
    user: "company@example.test",
    pass: "decrypted:encrypted-company-pass",
    from: "company@example.test",
  });
});

test("does not fall back to the company SMTP account when accountant SMTP is incomplete", () => {
  assert.equal(getSmtpSettings({ ...companySettings, accountantSmtpPass: "" }, true), null);
});
