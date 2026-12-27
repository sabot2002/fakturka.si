const assert = require("node:assert/strict");
const test = require("node:test");
const { getBackupFormat } = require("../backupFormat");

test("backup format defaults to ZIP and accepts supported values", () => {
  assert.equal(getBackupFormat(""), "zip");
  assert.equal(getBackupFormat("zip"), "zip");
  assert.equal(getBackupFormat(" FKTBACKUP "), "fktbackup");
});

test("backup format rejects unsupported values", () => {
  assert.throws(() => getBackupFormat("tar"), /BACKUP_FORMAT/);
});
