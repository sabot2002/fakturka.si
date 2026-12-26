const crypto = require("node:crypto");

const MEDIA_ASSETS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS media_assets (
  asset_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  mime_type VARCHAR(127) NOT NULL,
  content LONGBLOB NOT NULL,
  byte_length BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

function parseImageDataUri(dataUri) {
  if (dataUri == null || dataUri === "") return null;
  if (typeof dataUri !== "string") {
    throw new Error("Obrázok musí byť zakódovaný ako data URI.");
  }

  const match = dataUri.match(/^data:(image\/(?:png|jpeg|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!match) throw new Error("Formát obrázka nie je podporovaný.");

  const mimeType = match[1].toLowerCase();
  const encoded = match[2].replace(/\s/g, "");
  const content = Buffer.from(encoded, "base64");
  if (content.length === 0 || content.toString("base64") !== encoded) {
    throw new Error("Obrázok obsahuje neplatné Base64 údaje.");
  }

  const assetHash = crypto.createHash("sha256")
    .update(mimeType)
    .update("\0")
    .update(content)
    .digest("hex");
  return { assetHash, mimeType, content };
}

async function ensureMediaAssetsTable(connection) {
  await connection.query(MEDIA_ASSETS_TABLE_SQL);
}

async function storeImageDataUri(connection, dataUri) {
  const asset = parseImageDataUri(dataUri);
  if (!asset) return null;
  await connection.execute(
    `INSERT INTO media_assets (asset_hash, mime_type, content, byte_length)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE asset_hash = VALUES(asset_hash)`,
    [asset.assetHash, asset.mimeType, asset.content, asset.content.length],
  );
  return asset.assetHash;
}

async function loadImageDataUri(connection, assetHash) {
  if (!assetHash) return null;
  const [rows] = await connection.execute(
    "SELECT mime_type, content FROM media_assets WHERE asset_hash = ?",
    [String(assetHash)],
  );
  if (!rows.length) {
    throw new Error(`Chýba uložený obrázok ${assetHash}.`);
  }
  const content = Buffer.from(rows[0].content);
  return `data:${rows[0].mime_type};base64,${content.toString("base64")}`;
}

module.exports = {
  ensureMediaAssetsTable,
  loadImageDataUri,
  parseImageDataUri,
  storeImageDataUri,
};
