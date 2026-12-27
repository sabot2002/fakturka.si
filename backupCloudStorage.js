const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const axios = require("axios");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const PROVIDERS = new Set(["google", "onedrive"]);
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3";
const GOOGLE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const MICROSOFT_GRAPH_API = "https://graph.microsoft.com/v1.0";
const UPLOAD_CHUNK_SIZE = 10 * 1024 * 1024;
const MAX_BACKUP_SIZE = 2 * 1024 * 1024 * 1024;

function groupBackupFiles(files) {
  const grouped = new Map();
  const setPattern = /^fakturka-zaloha-.*-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})-(parts-\d{4}-database|data-\d{4}-of-\d{4})\.(zip|fktdb|fktpart)$/i;
  for (const file of files) {
    const match = String(file.name || "").match(setPattern);
    if (!match) continue;
    const [, backupId, componentName, extension] = match;
    const isDatabase = componentName.startsWith("parts-");
    const supportedExtensions = isDatabase ? ["zip", "fktdb"] : ["zip", "fktpart"];
    if (!supportedExtensions.includes(extension.toLowerCase())) continue;
    const entry = grouped.get(backupId) || {
      id: backupId,
      type: "set",
      name: `Zálohovacia sada ${String(file.createdAt || "").slice(0, 16).replace("T", " ")}`,
      createdAt: file.createdAt || null,
      files: [],
      size: 0,
      databaseCount: 0,
      dataPartIndexes: [],
      dataPartTotals: [],
    };
    entry.files.push({ id: file.id, name: file.name, size: Number(file.size) || 0 });
    entry.size += Number(file.size) || 0;
    if (componentName.startsWith("parts-")) {
      entry.databaseCount += 1;
      entry.expectedDataPartCount = Number(componentName.match(/^parts-(\d{4})-/)[1]);
    } else {
      const part = String(file.name).match(/-data-(\d{4})-of-(\d{4})\.(?:zip|fktpart)$/i);
      if (part) {
        entry.dataPartIndexes.push(Number(part[1]));
        entry.dataPartTotals.push(Number(part[2]));
      }
    }
    grouped.set(backupId, entry);
  }
  const backupSets = [...grouped.values()].map((entry) => {
    const expectedPartCount = entry.expectedDataPartCount ?? entry.dataPartTotals[0] ?? 0;
    const uniqueIndexes = new Set(entry.dataPartIndexes);
    const consistentTotals = entry.dataPartTotals.every((total) => total === expectedPartCount);
    return {
      id: entry.id,
      type: entry.type,
      name: entry.name,
      createdAt: entry.createdAt,
      files: entry.files,
      size: entry.size,
      dataPartCount: entry.dataPartIndexes.length,
      expectedDataPartCount: expectedPartCount,
      complete: entry.databaseCount === 1
        && entry.dataPartIndexes.length === expectedPartCount
        && uniqueIndexes.size === expectedPartCount
        && consistentTotals
        && Array.from({ length: expectedPartCount }, (_, index) => uniqueIndexes.has(index + 1)).every(Boolean),
    };
  });
  const legacyFiles = files
    .filter((file) => String(file.name || "").startsWith("fakturka-zaloha-")
      && String(file.name || "").endsWith(".fktbackup"))
    .map((file) => ({
      id: `legacy:${file.id}`,
      type: "legacy",
      name: file.name,
      createdAt: file.createdAt || null,
      size: Number(file.size) || 0,
      fileId: file.id,
    }));
  return [...backupSets, ...legacyFiles].sort((left, right) => (
    String(right.createdAt || "").localeCompare(String(left.createdAt || ""))
  ));
}

function assertProvider(provider) {
  if (!PROVIDERS.has(provider)) throw new Error("Neznámy poskytovateľ cloudového úložiska.");
}

function deriveEncryptionKey(encryptionKey) {
  if (typeof encryptionKey !== "string" || encryptionKey.trim().length < 32) {
    throw new Error("Pre cloudové úložiská nastavte v prostredí BACKUP_ENCRYPTION_KEY s dĺžkou aspoň 32 znakov.");
  }
  return crypto.createHash("sha256").update(encryptionKey).digest();
}

function encryptSecret(value, encryptionKey) {
  if (!value) return "";
  const key = deriveEncryptionKey(encryptionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return `v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSecret(value, encryptionKey) {
  if (!value) return "";
  const [version, ivHex, tagHex, ciphertextHex] = String(value).split(":");
  if (version !== "v1" || !ivHex || !tagHex || !ciphertextHex) {
    throw new Error("Uložené prihlasovacie údaje cloudového úložiska majú neplatný formát.");
  }
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      deriveEncryptionKey(encryptionKey),
      Buffer.from(ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextHex, "hex")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("Cloudové prihlasovacie údaje sa nepodarilo rozšifrovať. Skontrolujte BACKUP_ENCRYPTION_KEY.");
  }
}

function createBackupCloudStorage({ dataDirectory, encryptionKey }) {
  if (!dataDirectory) throw new Error("Chýba dátový priečinok pre nastavenia cloudovej zálohy.");
  const configurationPath = path.join(dataDirectory, ".backup-cloud.json");

  function readConfiguration() {
    if (!fs.existsSync(configurationPath)) return { providers: {} };
    const parsed = JSON.parse(fs.readFileSync(configurationPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Nastavenia cloudovej zálohy sú poškodené.");
    }
    return { providers: parsed.providers && typeof parsed.providers === "object" ? parsed.providers : {} };
  }

  function writeConfiguration(configuration) {
    fs.mkdirSync(path.dirname(configurationPath), { recursive: true });
    const temporaryPath = `${configurationPath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(configuration, null, 2), {
        flag: "wx",
        mode: 0o600,
      });
      fs.renameSync(temporaryPath, configurationPath);
      fs.chmodSync(configurationPath, 0o600);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      throw error;
    }
  }

  function getProvider(provider) {
    assertProvider(provider);
    const saved = readConfiguration().providers[provider] || {};
    return {
      ...saved,
      clientSecret: decryptSecret(saved.clientSecretEncrypted, encryptionKey),
      refreshToken: decryptSecret(saved.refreshTokenEncrypted, encryptionKey),
      accessToken: decryptSecret(saved.accessTokenEncrypted, encryptionKey),
    };
  }

  function getStatus() {
    const config = readConfiguration();
    return Object.fromEntries([...PROVIDERS].map((provider) => {
      const saved = config.providers[provider] || {};
      return [provider, {
        clientId: saved.clientId || "",
        tenant: saved.tenant || "common",
        configured: Boolean(saved.clientId && saved.clientSecretEncrypted),
        connected: Boolean(saved.refreshTokenEncrypted),
      }];
    }));
  }

  function saveProvider(provider, input) {
    assertProvider(provider);
    if (!input || typeof input.clientId !== "string" || !input.clientId.trim()) {
      throw new Error("Zadajte OAuth Client ID.");
    }
    const configuration = readConfiguration();
    const previous = configuration.providers[provider] || {};
    const clientId = input.clientId.trim();
    const clientSecret = String(input.clientSecret || "");
    if (clientSecret && clientSecret.length < 8) {
      throw new Error("OAuth Client Secret je príliš krátky.");
    }
    if (!clientSecret && !previous.clientSecretEncrypted) {
      throw new Error("Zadajte OAuth Client Secret.");
    }
    const identityChanged = previous.clientId !== clientId;
    configuration.providers[provider] = {
      clientId,
      clientSecretEncrypted: clientSecret
        ? encryptSecret(clientSecret, encryptionKey)
        : previous.clientSecretEncrypted,
      tenant: provider === "onedrive"
        ? String(input.tenant || previous.tenant || "common").trim()
        : undefined,
      ...(identityChanged ? {} : {
        refreshTokenEncrypted: previous.refreshTokenEncrypted || "",
        accessTokenEncrypted: previous.accessTokenEncrypted || "",
        expiresAt: Number(previous.expiresAt) || 0,
      }),
    };
    writeConfiguration(configuration);
    return getStatus()[provider];
  }

  function getAuthorizationUrl(provider, redirectUri, state) {
    const config = getProvider(provider);
    if (!config.clientId || !config.clientSecret) {
      throw new Error("Najprv uložte OAuth Client ID a Client Secret.");
    }
    const parameters = new URLSearchParams({
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: provider === "onedrive" ? "query" : "query",
      state,
      scope: provider === "google"
        ? "https://www.googleapis.com/auth/drive.file"
        : "offline_access Files.ReadWrite.AppFolder User.Read",
      ...(provider === "google" ? { access_type: "offline", prompt: "consent" } : {}),
    });
    const authorizationEndpoint = provider === "google"
      ? "https://accounts.google.com/o/oauth2/v2/auth"
      : `https://login.microsoftonline.com/${encodeURIComponent(config.tenant || "common")}/oauth2/v2.0/authorize`;
    return `${authorizationEndpoint}?${parameters.toString()}`;
  }

  async function exchangeAuthorizationCode(provider, { code, redirectUri }) {
    const config = getProvider(provider);
    const endpoint = provider === "google"
      ? GOOGLE_TOKEN_URL
      : `https://login.microsoftonline.com/${encodeURIComponent(config.tenant || "common")}/oauth2/v2.0/token`;
    const response = await axios.post(endpoint, new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      ...(provider === "google" ? { scope: "https://www.googleapis.com/auth/drive.file" } : {}),
    }), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 30000,
    });
    if (!response.data?.access_token) throw new Error("OAuth odpoveď neobsahovala prístupový token.");
    const saved = readConfiguration();
    const current = saved.providers[provider] || {};
    saved.providers[provider] = {
      ...current,
      refreshTokenEncrypted: response.data.refresh_token
        ? encryptSecret(response.data.refresh_token, encryptionKey)
        : current.refreshTokenEncrypted || "",
      accessTokenEncrypted: encryptSecret(response.data.access_token, encryptionKey),
      expiresAt: Date.now() + Number(response.data.expires_in || 3600) * 1000,
    };
    if (!saved.providers[provider].refreshTokenEncrypted) {
      throw new Error("Poskytovateľ neposlal obnovovací token. Odpojte a znovu pripojte konto.");
    }
    writeConfiguration(saved);
  }

  async function accessToken(provider) {
    const config = getProvider(provider);
    if (!config.refreshToken) {
      throw new Error("Cloudové úložisko nie je pripojené. Najprv ho autorizujte.");
    }
    if (config.accessToken && config.expiresAt > Date.now() + 60_000) return config.accessToken;

    const endpoint = provider === "google"
      ? GOOGLE_TOKEN_URL
      : `https://login.microsoftonline.com/${encodeURIComponent(config.tenant || "common")}/oauth2/v2.0/token`;
    const response = await axios.post(endpoint, new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token",
      ...(provider === "onedrive"
        ? { scope: "offline_access Files.ReadWrite.AppFolder User.Read" }
        : {}),
    }), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 30000,
    });
    if (!response.data?.access_token) throw new Error("Obnovenie cloudového prístupu zlyhalo.");
    const saved = readConfiguration();
    const current = saved.providers[provider] || {};
    saved.providers[provider] = {
      ...current,
      accessTokenEncrypted: encryptSecret(response.data.access_token, encryptionKey),
      refreshTokenEncrypted: response.data.refresh_token
        ? encryptSecret(response.data.refresh_token, encryptionKey)
        : current.refreshTokenEncrypted,
      expiresAt: Date.now() + Number(response.data.expires_in || 3600) * 1000,
    };
    writeConfiguration(saved);
    return response.data.access_token;
  }

  async function uploadGoogle(filePath, fileName, token) {
    const fileSize = fs.statSync(filePath).size;
    const { data: uploadSession } = await axios.post(
      `${GOOGLE_UPLOAD_API}/files?uploadType=resumable&fields=id,name,webViewLink,size`,
      { name: fileName, mimeType: "application/octet-stream" },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "application/octet-stream",
          "X-Upload-Content-Length": String(fileSize),
        },
        timeout: 30000,
      },
    );
    const uploadUrl = uploadSession.headers.location;
    if (!uploadUrl) throw new Error("Google Drive neposlal adresu na nahratie súboru.");
    const response = await axios.put(uploadUrl, fs.createReadStream(filePath), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(fileSize),
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 0,
    });
    return {
      id: response.data.id,
      name: response.data.name,
      webUrl: response.data.webViewLink || "",
      size: response.data.size || fileSize,
    };
  }

  async function uploadOneDrive(filePath, fileName, token) {
    const fileSize = fs.statSync(filePath).size;
    const { data: session } = await axios.post(
      `${MICROSOFT_GRAPH_API}/me/drive/special/approot:/${encodeURIComponent(fileName)}:/createUploadSession`,
      { item: { "@microsoft.graph.conflictBehavior": "rename", name: fileName } },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 30000 },
    );
    if (!session.uploadUrl) throw new Error("OneDrive neposlal adresu na nahratie súboru.");
    let lastResponse;
    for (let start = 0; start < fileSize; start += UPLOAD_CHUNK_SIZE) {
      const end = Math.min(start + UPLOAD_CHUNK_SIZE, fileSize) - 1;
      lastResponse = await axios.put(
        session.uploadUrl,
        fs.createReadStream(filePath, { start, end }),
        {
          headers: {
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
          timeout: 0,
        },
      );
    }
    return {
      id: lastResponse.data.id,
      name: lastResponse.data.name,
      webUrl: lastResponse.data.webUrl || "",
      size: lastResponse.data.size || fileSize,
    };
  }

  async function upload(provider, filePath, fileName) {
    assertProvider(provider);
    const token = await accessToken(provider);
    return provider === "google"
      ? uploadGoogle(filePath, fileName, token)
      : uploadOneDrive(filePath, fileName, token);
  }

  async function listFiles(provider) {
    assertProvider(provider);
    const token = await accessToken(provider);
    const headers = { Authorization: `Bearer ${token}` };
    if (provider === "google") {
      const files = [];
      let pageToken;
      do {
        const response = await axios.get(`${GOOGLE_DRIVE_API}/files`, {
          headers,
          params: {
            q: "name contains 'fakturka-zaloha-' and trashed = false",
            orderBy: "createdTime desc",
            pageSize: 100,
            fields: "nextPageToken,files(id,name,size,createdTime,webViewLink)",
            ...(pageToken ? { pageToken } : {}),
          },
          timeout: 30000,
        });
        files.push(...(response.data.files || []));
        pageToken = response.data.nextPageToken;
        if (files.length >= 10_000 && pageToken) {
          throw new Error("Cloudové úložisko obsahuje príliš veľa záložných súborov. Odstráňte staré zálohy.");
        }
      } while (pageToken);
      return files.map((file) => ({
        id: file.id,
        name: file.name,
        size: Number(file.size || 0),
        createdAt: file.createdTime || null,
        webUrl: file.webViewLink || "",
      }));
    }
    let nextUrl = `${MICROSOFT_GRAPH_API}/me/drive/special/approot/children`;
    let params = { "$select": "id,name,size,createdDateTime,webUrl", "$top": 100 };
    const files = [];
    while (nextUrl) {
      const response = await axios.get(nextUrl, { headers, params, timeout: 30000 });
      files.push(...(response.data.value || []));
      nextUrl = response.data["@odata.nextLink"] || "";
      params = undefined;
      if (files.length >= 10_000 && nextUrl) {
        throw new Error("Cloudové úložisko obsahuje príliš veľa záložných súborov. Odstráňte staré zálohy.");
      }
    }
    return files
      .filter((file) => String(file.name || "").startsWith("fakturka-zaloha-"))
      .map((file) => ({
        id: file.id,
        name: file.name,
        size: Number(file.size || 0),
        createdAt: file.createdDateTime || null,
        webUrl: file.webUrl || "",
      }));
  }

  async function download(provider, fileId, destinationPath) {
    assertProvider(provider);
    if (!String(fileId || "").trim()) throw new Error("Chýba identifikátor cloudovej zálohy.");
    const token = await accessToken(provider);
    const url = provider === "google"
      ? `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`
      : `${MICROSOFT_GRAPH_API}/me/drive/items/${encodeURIComponent(fileId)}/content`;
    const response = await axios.get(url, {
      headers: { Authorization: `Bearer ${token}` },
      responseType: "stream",
      timeout: 30000,
      maxRedirects: 5,
    });
    const contentLength = Number(response.headers["content-length"]);
    if (Number.isFinite(contentLength) && contentLength > MAX_BACKUP_SIZE) {
      response.data.destroy();
      throw new Error("Cloudová záloha prekračuje limit 2 GB.");
    }
    let downloadedSize = 0;
    const sizeLimiter = new Transform({
      transform(chunk, _encoding, callback) {
        downloadedSize += chunk.length;
        if (downloadedSize > MAX_BACKUP_SIZE) {
          callback(new Error("Cloudová záloha prekračuje limit 2 GB."));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        response.data,
        sizeLimiter,
        fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
      );
    } catch (error) {
      fs.rmSync(destinationPath, { force: true });
      throw error;
    }
  }

  return {
    download,
    exchangeAuthorizationCode,
    getAuthorizationUrl,
    getStatus,
    listFiles,
    saveProvider,
    upload,
  };
}

module.exports = {
  createBackupCloudStorage,
  decryptSecret,
  encryptSecret,
  groupBackupFiles,
};
