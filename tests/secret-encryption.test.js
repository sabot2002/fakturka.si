const assert = require("node:assert/strict");
const test = require("node:test");
const { decryptText, encryptText, isEncryptedText } = require("../secretEncryption");

const encryptionKey = "test-encryption-key";

test("round-trips encrypted SMTP passwords and preserves plaintext passwords", () => {
  const encrypted = encryptText("correct:password", encryptionKey);

  assert.equal(isEncryptedText(encrypted), true);
  assert.equal(decryptText(encrypted, encryptionKey), "correct:password");
  assert.equal(decryptText("legacy:plaintext", encryptionKey), "legacy:plaintext");
});

test("fails explicitly when an encrypted password cannot be decrypted", () => {
  const encrypted = encryptText("correct-password", encryptionKey);

  assert.throws(
    () => decryptText(encrypted, "different-encryption-key"),
    (error) => error.code === "SECRET_DECRYPTION_FAILED"
      && /ENCRYPTION_KEY/.test(error.message),
  );
});
