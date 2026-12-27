const SUPPORTED_BACKUP_FORMATS = new Set(["zip", "fktbackup"]);

function getBackupFormat(value = process.env.BACKUP_FORMAT) {
  const format = String(value || "zip").trim().toLowerCase();
  if (!SUPPORTED_BACKUP_FORMATS.has(format)) {
    throw new Error("BACKUP_FORMAT musí byť „zip“ alebo „fktbackup“.");
  }
  return format;
}

module.exports = { getBackupFormat };
