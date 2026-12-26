const assert = require("node:assert/strict");
const test = require("node:test");
const { EmailRecipientError, parseEmailRecipients } = require("../emailRecipients");

test("parses and trims comma- and semicolon-separated recipients", () => {
  assert.deepEqual(
    parseEmailRecipients(" first@example.com, second@example.com ; third@example.com "),
    ["first@example.com", "second@example.com", "third@example.com"],
  );
});

test("rejects empty or malformed recipients and removes duplicates", () => {
  assert.throws(() => parseEmailRecipients(""), EmailRecipientError);
  assert.throws(() => parseEmailRecipients("valid@example.com,not-an-email"), EmailRecipientError);
  assert.deepEqual(
    parseEmailRecipients("first@example.com, FIRST@example.com"),
    ["first@example.com"],
  );
});
