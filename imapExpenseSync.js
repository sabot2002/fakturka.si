const { ImapFlow } = require("imapflow");
const { simpleParser } = require("mailparser");
const { detectFileType, safeFileName } = require("./expenseArchive");
const { getImapSettings } = require("./imapSettings");

const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const MAX_MESSAGES_PER_SYNC = 50;
const MAX_ATTACHMENTS_PER_MESSAGE = 30;

function messageDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function buildEmailMetadata(message, parsed) {
  return {
    messageId: String(parsed.messageId || message.envelope?.messageId || "").slice(0, 500),
    from: String(parsed.from?.text || message.envelope?.from?.[0]?.address || "").slice(0, 320),
    subject: String(parsed.subject || message.envelope?.subject || "").slice(0, 500),
    receivedAt: messageDate(parsed.date || message.internalDate),
  };
}

async function verifyImapConnection({ settings, decryptPassword, clientFactory = (options) => new ImapFlow(options) }) {
  const options = getImapSettings(settings, decryptPassword);
  if (!options) throw new Error("IMAP nie je pre firmu zapnutý.");
  const client = clientFactory(options);
  try {
    await client.connect();
  } finally {
    if (client.usable) await client.logout();
  }
}

async function syncImapAttachments({
  companyId,
  settings,
  decryptPassword,
  store,
  archive,
  clientFactory = (options) => new ImapFlow(options),
}) {
  const options = getImapSettings(settings, decryptPassword);
  if (!options) return { skipped: true, count: 0, messages: 0, warnings: [] };

  const client = clientFactory(options);
  let mailboxLock = null;
  let processedMessages = 0;
  let archivedCount = 0;
  let skippedAttachments = 0;
  const warnings = [];

  try {
    await client.connect();
    mailboxLock = await client.getMailboxLock("INBOX");
    const mailbox = client.mailbox;
    if (!mailbox || mailbox.uidNext == null || mailbox.uidValidity == null) {
      throw new Error("IMAP server nevrátil platné údaje schránky INBOX.");
    }

    const uidValidity = String(mailbox.uidValidity);
    const state = await store.getSyncState(companyId);
    const lastUid = String(state.imapUidValidity || "") === uidValidity
      ? Number(state.imapLastUid) || 0
      : 0;
    const lastAvailableUid = Number(mailbox.uidNext) - 1;
    if (lastAvailableUid <= lastUid) {
      await store.updateImapProgress(companyId, uidValidity, lastUid, new Date().toISOString());
      await store.setChannelSyncResult(companyId, "imap", {
        syncedAt: new Date().toISOString(),
        error: null,
      });
      return { skipped: false, count: 0, messages: 0, warnings };
    }

    const endUid = Math.min(lastAvailableUid, lastUid + MAX_MESSAGES_PER_SYNC);
    const messages = await client.fetchAll(
      `${lastUid + 1}:${endUid}`,
      { uid: true, size: true, envelope: true, internalDate: true },
      { uid: true },
    );
    messages.sort((left, right) => left.uid - right.uid);

    for (const message of messages) {
      if (message.size > MAX_MESSAGE_BYTES) {
        skippedAttachments++;
        warnings.push(`IMAP UID ${message.uid}: email presahuje limit ${MAX_MESSAGE_BYTES / 1024 / 1024} MB.`);
        await store.updateImapProgress(companyId, uidValidity, message.uid, new Date().toISOString());
        processedMessages++;
        continue;
      }

      const fullMessage = await client.fetchOne(
        String(message.uid),
        { uid: true, source: { maxLength: MAX_MESSAGE_BYTES + 1 } },
        { uid: true },
      );
      if (!fullMessage || !Buffer.isBuffer(fullMessage.source)
        || fullMessage.source.length > MAX_MESSAGE_BYTES) {
        throw new Error(`Email s UID ${message.uid} sa nepodarilo bezpečne načítať.`);
      }

      const parsed = await simpleParser(fullMessage.source, {
        maxHtmlLengthToParse: 1_000_000,
        skipHtmlToText: true,
      });
      const email = buildEmailMetadata(message, parsed);
      const attachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];
      if (attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
        warnings.push(`IMAP UID ${message.uid}: počet príloh presahuje limit.`);
        await store.updateImapProgress(companyId, uidValidity, message.uid, new Date().toISOString());
        processedMessages++;
        continue;
      }

      for (let index = 0; index < attachments.length; index++) {
        const attachment = attachments[index];
        if (!Buffer.isBuffer(attachment.content) || attachment.content.length === 0) {
          skippedAttachments++;
          continue;
        }
        if (attachment.content.length > MAX_MESSAGE_BYTES) {
          skippedAttachments++;
          warnings.push(`IMAP UID ${message.uid}: príloha presahuje limit.`);
          continue;
        }

        let fileType;
        try {
          fileType = detectFileType(attachment.content);
        } catch (error) {
          if (!/nepodporovaný formát|prázdna alebo nemá platný formát/.test(error.message)) throw error;
          skippedAttachments++;
          continue;
        }

        const file = archive.archiveBuffer({
          companyId,
          buffer: attachment.content,
        });
        const stored = await store.addEmailAttachment({
          companyId,
          uidValidity,
          uid: message.uid,
          attachmentIndex: index,
          filename: safeFileName(attachment.filename || `doklad.${fileType.extension}`),
          contentType: file.contentType,
          email,
          file,
        });
        if (stored.created) archivedCount++;
      }

      await store.updateImapProgress(companyId, uidValidity, message.uid, new Date().toISOString());
      processedMessages++;
    }

    await store.updateImapProgress(companyId, uidValidity, endUid, new Date().toISOString());
    const moreAvailable = endUid < lastAvailableUid;
    await store.setChannelSyncResult(companyId, "imap", {
      syncedAt: new Date().toISOString(),
      error: null,
    });
    return {
      skipped: false,
      count: archivedCount,
      messages: processedMessages,
      skippedAttachments,
      moreAvailable,
      warnings,
    };
  } catch (error) {
    await store.setChannelSyncResult(companyId, "imap", {
      syncedAt: null,
      error: error.message,
    });
    throw error;
  } finally {
    if (mailboxLock) mailboxLock.release();
    if (client.usable) await client.logout();
  }
}

module.exports = {
  MAX_MESSAGE_BYTES,
  MAX_MESSAGES_PER_SYNC,
  buildEmailMetadata,
  syncImapAttachments,
  verifyImapConnection,
};
