const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createAdminUnlockExpiry,
  getAdminTimeoutMinutes,
  hasValidAdminCredentials,
  isAdminUnlockActive,
} = require("../adminAccess");

test("requires both the configured administrator username and password", () => {
  assert.equal(hasValidAdminCredentials("sabot", "secret", "sabot", "secret"), true);
  assert.equal(hasValidAdminCredentials(" SABOT ", "secret", "sabot", "secret"), true);
  assert.equal(hasValidAdminCredentials("other", "secret", "sabot", "secret"), false);
  assert.equal(hasValidAdminCredentials("sabot", "wrong", "sabot", "secret"), false);
});

test("rejects missing or non-string administrator credentials", () => {
  assert.equal(hasValidAdminCredentials("", "secret", "sabot", "secret"), false);
  assert.equal(hasValidAdminCredentials(undefined, "secret", "sabot", "secret"), false);
  assert.equal(hasValidAdminCredentials("sabot", "", "sabot", ""), false);
  assert.equal(hasValidAdminCredentials(null, "secret", "sabot", "secret"), false);
});

test("uses a five-minute default and validates configured timeout bounds", () => {
  assert.equal(getAdminTimeoutMinutes(undefined), 5);
  assert.equal(getAdminTimeoutMinutes(5), 5);
  assert.equal(getAdminTimeoutMinutes(1440), 1440);
  assert.equal(getAdminTimeoutMinutes(0), 5);
  assert.equal(getAdminTimeoutMinutes(1441), 5);
});

test("expires administrator unlock exactly after the configured duration", () => {
  const unlockedAt = 1_000_000;
  const expiresAt = createAdminUnlockExpiry(unlockedAt, 5);
  assert.equal(expiresAt, unlockedAt + 5 * 60 * 1000);
  assert.equal(isAdminUnlockActive(expiresAt, expiresAt - 1), true);
  assert.equal(isAdminUnlockActive(expiresAt, expiresAt), false);
});
