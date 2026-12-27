const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const axios = require("axios");
const {
  createBackupCloudStorage,
  encryptSecret,
  groupBackupFiles,
} = require("../backupCloudStorage");

test("groups cloud backup sets and excludes incomplete or duplicated sets from restore", () => {
  const backupId = "12345678-1234-1234-1234-123456789abc";
  const prefix = `fakturka-zaloha-kompletna-2026-12-27_20-40-01Z-${backupId}`;
  const files = groupBackupFiles([
    { id: "database", name: `${prefix}-parts-0002-database.zip`, size: 10 },
    { id: "part-1", name: `${prefix}-data-0001-of-0002.zip`, size: 20 },
    { id: "part-2", name: `${prefix}-data-0002-of-0002.zip`, size: 30 },
    { id: "incomplete-db", name: "fakturka-zaloha-kompletna-2026-12-27_20-40-01Z-87654321-1234-1234-1234-123456789abc-parts-0002-database.fktdb" },
    { id: "duplicate-db", name: "fakturka-zaloha-kompletna-2026-12-27_20-40-01Z-abcdef12-1234-1234-1234-123456789abc-parts-0001-database.fktdb" },
    { id: "duplicate-1a", name: "fakturka-zaloha-kompletna-2026-12-27_20-40-01Z-abcdef12-1234-1234-1234-123456789abc-data-0001-of-0001.fktpart" },
    { id: "duplicate-1b", name: "fakturka-zaloha-kompletna-2026-12-27_20-40-01Z-abcdef12-1234-1234-1234-123456789abc-data-0001-of-0001.fktpart" },
    { id: "legacy", name: "fakturka-zaloha-kompletna-2026-12-27.fktbackup" },
  ]);

  assert.equal(files.length, 4);
  assert.equal(files.find((file) => file.id === backupId).complete, true);
  assert.equal(files.find((file) => file.id === "87654321-1234-1234-1234-123456789abc").complete, false);
  assert.equal(files.find((file) => file.id === "abcdef12-1234-1234-1234-123456789abc").complete, false);
  assert.equal(files.find((file) => file.type === "legacy").id, "legacy:legacy");
});

test("cloud client secrets are persisted encrypted and never returned by status", () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-cloud-test-"));
  const encryptionKey = "a-unique-test-encryption-key-with-more-than-32-characters";
  try {
    const cloud = createBackupCloudStorage({ dataDirectory, encryptionKey });
    const status = cloud.saveProvider("google", {
      clientId: "client-id.apps.googleusercontent.com",
      clientSecret: "private-client-secret-value",
    });
    const stored = fs.readFileSync(path.join(dataDirectory, ".backup-cloud.json"), "utf8");

    assert.equal(status.configured, true);
    assert.equal(status.connected, false);
    assert.equal(stored.includes("private-client-secret-value"), false);
    assert.equal(cloud.getStatus().google.clientId, "client-id.apps.googleusercontent.com");
    assert.throws(() => cloud.saveProvider("unknown", {
      clientId: "client",
      clientSecret: "secret-value",
    }), /neznámy poskytovateľ/i);
  } finally {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test("cloud secrets require an explicit strong encryption key", () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-cloud-test-"));
  try {
    const cloud = createBackupCloudStorage({ dataDirectory, encryptionKey: "short" });
    assert.throws(() => cloud.saveProvider("onedrive", {
      clientId: "client-id",
      clientSecret: "private-client-secret",
    }), /ENCRYPTION_KEY/);
  } finally {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test("cloud restore rejects oversized files before writing them to disk", async () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-cloud-test-"));
  const destinationPath = path.join(dataDirectory, "restore.fktbackup");
  const encryptionKey = "a-unique-test-encryption-key-with-more-than-32-characters";
  const configPath = path.join(dataDirectory, ".backup-cloud.json");
  const originalGet = axios.get;
  try {
    const cloud = createBackupCloudStorage({ dataDirectory, encryptionKey });
    cloud.saveProvider("google", {
      clientId: "client-id.apps.googleusercontent.com",
      clientSecret: "private-client-secret-value",
    });
    const configuration = JSON.parse(fs.readFileSync(configPath, "utf8"));
    configuration.providers.google = {
      ...configuration.providers.google,
      refreshTokenEncrypted: encryptSecret("refresh-token", encryptionKey),
      accessTokenEncrypted: encryptSecret("access-token", encryptionKey),
      expiresAt: Date.now() + 10 * 60_000,
    };
    fs.writeFileSync(configPath, JSON.stringify(configuration));
    axios.get = async () => ({
      headers: { "content-length": String(2 * 1024 * 1024 * 1024 + 1) },
      data: new Readable({ read() {} }),
    });

    await assert.rejects(cloud.download("google", "file-id", destinationPath), /2 GB/);
    assert.equal(fs.existsSync(destinationPath), false);
  } finally {
    axios.get = originalGet;
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});
