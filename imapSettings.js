class ImapSettingsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ImapSettingsError";
    this.status = status;
  }
}

function isImapEnabled(settings) {
  return settings?.imapEnabled === true || settings?.imapEnabled === "true";
}

function getImapSettings(settings, decryptPassword = (value) => value) {
  if (!isImapEnabled(settings)) return null;

  const host = String(settings.imapHost || "").trim();
  const user = String(settings.imapUser || "").trim();
  const pass = decryptPassword(settings.imapPass);
  const encryption = String(settings.imapEncryption || "TLS").toUpperCase();
  const defaultPort = encryption === "STARTTLS" ? 143 : 993;
  const port = Number(settings.imapPort || defaultPort);

  if (!host || !user || !pass || pass === "********") {
    throw new ImapSettingsError("Doplňte IMAP server, prihlasovacie meno a heslo.");
  }
  if (!["TLS", "STARTTLS"].includes(encryption)) {
    throw new ImapSettingsError("Vyberte zabezpečené IMAP šifrovanie TLS alebo STARTTLS.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ImapSettingsError("IMAP port musí byť celé číslo od 1 do 65535.");
  }

  return {
    host,
    port,
    secure: encryption === "TLS",
    ...(encryption === "STARTTLS" ? { doSTARTTLS: true } : {}),
    auth: { user, pass },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    maxLiteralSize: 25 * 1024 * 1024,
    maxResponseSize: 30 * 1024 * 1024,
    tls: { rejectUnauthorized: true },
  };
}

function validateImapSettings(settings) {
  if (!isImapEnabled(settings)) return;
  const host = String(settings.imapHost || "").trim();
  const user = String(settings.imapUser || "").trim();
  const pass = settings.imapPass;
  const encryption = String(settings.imapEncryption || "TLS").toUpperCase();
  const port = Number(settings.imapPort || (encryption === "STARTTLS" ? 143 : 993));

  if (!host || !user || !pass) {
    throw new ImapSettingsError("Pri zapnutom IMAP doplňte server, prihlasovacie meno a heslo.");
  }
  if (!["TLS", "STARTTLS"].includes(encryption)) {
    throw new ImapSettingsError("IMAP musí používať TLS alebo STARTTLS.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ImapSettingsError("IMAP port musí byť celé číslo od 1 do 65535.");
  }
}

module.exports = { ImapSettingsError, getImapSettings, isImapEnabled, validateImapSettings };
