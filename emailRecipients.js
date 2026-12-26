class EmailRecipientError extends Error {
  constructor(message) {
    super(message);
    this.name = "EmailRecipientError";
  }
}

function parseEmailRecipients(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new EmailRecipientError("Zadajte aspoň jednu e-mailovú adresu.");
  }

  const recipients = value.split(/[;,]/).map((recipient) => recipient.trim());
  if (recipients.some((recipient) => !recipient)) {
    throw new EmailRecipientError("Skontrolujte oddeľovače medzi e-mailovými adresami.");
  }

  const emailPattern = /^[^\s@<>(),;]+@[^\s@<>(),;]+\.[^\s@<>(),;]+$/;
  const invalidRecipients = recipients.filter((recipient) => !emailPattern.test(recipient));
  if (invalidRecipients.length) {
    throw new EmailRecipientError(
      `Neplatná e-mailová adresa: ${invalidRecipients.join(", ")}`,
    );
  }

  const uniqueRecipients = new Map();
  for (const recipient of recipients) {
    const key = recipient.toLowerCase();
    if (!uniqueRecipients.has(key)) uniqueRecipients.set(key, recipient);
  }
  return [...uniqueRecipients.values()];
}

module.exports = { EmailRecipientError, parseEmailRecipients };
