const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flattenSettings,
  mergeLegacySmtpPasswords,
  parseSettingsRow,
  unflattenSettings,
} = require("../appDataStore");

test("stores nested settings as individual escaped key paths and restores them", () => {
  const settings = JSON.parse(`{
    "activeCompanyId": "company-1",
    "perCompany": {
      "company/1": { "smtpPass": "encrypted-value", "enabled": true },
      "empty": {}
    },
    "users": { "user~1": { "role": "admin", "visibleYears": [2025, 2026] } }
  }`);

  const rows = flattenSettings(settings);
  assert(rows.some(([key]) => key === "/perCompany/company~11/smtpPass"));
  assert(rows.some(([key]) => key === "/users/user~01/visibleYears"));
  assert(rows.some(([key]) => key === "/perCompany/empty"));
  assert.deepStrictEqual(unflattenSettings(rows), settings);
});

test("preserves special object keys without changing object prototypes", () => {
  const settings = JSON.parse('{"__proto__":{"polluted":true}}');
  const restored = unflattenSettings(flattenSettings(settings));

  assert.deepStrictEqual(restored, settings);
  assert.equal(Object.prototype.polluted, undefined);
});

test("treats a blank legacy user logo as empty and reports other invalid JSON", () => {
  const logo = `data:image/png;base64,${Buffer.from("logo").toString("base64")}`;
  assert.deepStrictEqual(parseSettingsRow({
    setting_key: "/users/USER_1/customLogoBase64",
    setting_value_json: "",
  }), ["/users/USER_1/customLogoBase64", ""]);
  assert.deepStrictEqual(parseSettingsRow({
    setting_key: "/users/USER_1/customLogoBase64",
    setting_value_json: logo,
  }), ["/users/USER_1/customLogoBase64", logo]);
  assert.throws(() => parseSettingsRow({
    setting_key: "/users/USER_1/customLogoBase64",
    setting_value_json: "data:image/png;base64,invalid",
  }), /Logo v nastavení .* má neplatný formát/);
  assert.throws(() => parseSettingsRow({
    setting_key: "/users/USER_1/role",
    setting_value_json: "",
  }), /Nastavenie .* má neplatnú JSON hodnotu/);
});

test("restores legacy SMTP passwords only when the configured account still matches", () => {
  const settings = {
    perCompany: {
      vertis: {
        smtpHost: "smtp.example.test",
        smtpUser: "mail@example.test",
        smtpPass: "stale-database-password",
        accountantSmtpHost: "accountant.example.test",
        accountantSmtpUser: "accountant@example.test",
      },
      other: {
        smtpHost: "smtp.example.test",
        smtpUser: "different@example.test",
        smtpPass: "keep-this-password",
      },
    },
  };
  const legacySettings = {
    perCompany: {
      vertis: {
        smtpHost: "SMTP.EXAMPLE.TEST",
        smtpUser: "MAIL@example.test",
        smtpPass: "last-working-password",
        accountantSmtpHost: "accountant.example.test",
        accountantSmtpUser: "accountant@example.test",
        accountantSmtpPass: "legacy-accountant-password",
      },
      other: {
        smtpHost: "smtp.example.test",
        smtpUser: "someone-else@example.test",
        smtpPass: "must-not-be-copied",
      },
    },
  };

  assert.equal(mergeLegacySmtpPasswords(settings, legacySettings), true);
  assert.equal(settings.perCompany.vertis.smtpPass, "last-working-password");
  assert.equal(settings.perCompany.vertis.accountantSmtpPass, "legacy-accountant-password");
  assert.equal(settings.perCompany.other.smtpPass, "keep-this-password");
});

test("does not restore masked or missing legacy SMTP passwords", () => {
  const settings = {
    perCompany: {
      vertis: { smtpHost: "smtp.example.test", smtpUser: "mail@example.test", smtpPass: "keep" },
    },
  };
  const legacySettings = {
    perCompany: {
      vertis: { smtpHost: "smtp.example.test", smtpUser: "mail@example.test", smtpPass: "********" },
    },
  };

  assert.equal(mergeLegacySmtpPasswords(settings, legacySettings), false);
  assert.equal(settings.perCompany.vertis.smtpPass, "keep");
});
