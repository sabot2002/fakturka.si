const crypto = require("node:crypto");

function isEncryptedText(text) {
  return typeof text === "string"
    && /^[0-9a-f]{32}:(?:[0-9a-f]{32})+$/i.test(text);
}

function encryptText(text, encryptionKey) {
  if (!text || text === "********") return text;
  const key = Buffer.from(String(encryptionKey).padEnd(32).slice(0, 32));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return `${iv.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptText(text, encryptionKey) {
  if (!text || !isEncryptedText(text)) return text;

  try {
    const [ivHex, encryptedHex] = text.split(":");
    const key = Buffer.from(String(encryptionKey).padEnd(32).slice(0, 32));
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, Buffer.from(ivHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedHex, "hex")),
      decipher.final(),
    ]).toString();
  } catch {
    const error = new Error(
      "Uložené SMTP heslo sa nepodarilo rozšifrovať. Skontrolujte ENCRYPTION_KEY alebo zadajte heslo znova v nastaveniach.",
    );
    error.code = "SECRET_DECRYPTION_FAILED";
    throw error;
  }
}

module.exports = { decryptText, encryptText, isEncryptedText };
