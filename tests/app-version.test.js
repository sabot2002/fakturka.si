const assert = require("node:assert/strict");
const test = require("node:test");
const { nextAppVersion } = require("../appVersion");

test("increments the two-digit app version", () => {
  assert.equal(nextAppVersion("1.00"), "1.01");
  assert.equal(nextAppVersion("1.09"), "1.10");
  assert.equal(nextAppVersion("1.99"), "1.100");
});

test("rejects malformed app versions", () => {
  assert.throws(() => nextAppVersion("1.0"), /Neplatná verzia aplikácie/);
});
