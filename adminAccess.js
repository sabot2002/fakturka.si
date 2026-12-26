const DEFAULT_ADMIN_TIMEOUT_MINUTES = 5;
const MAX_ADMIN_TIMEOUT_MINUTES = 1440;

function getAdminTimeoutMinutes(value) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_ADMIN_TIMEOUT_MINUTES
    ? minutes
    : DEFAULT_ADMIN_TIMEOUT_MINUTES;
}

function createAdminUnlockExpiry(now, timeoutMinutes) {
  return Number(now) + getAdminTimeoutMinutes(timeoutMinutes) * 60 * 1000;
}

function isAdminUnlockActive(expiresAt, now = Date.now()) {
  const expiry = Number(expiresAt);
  return Number.isFinite(expiry) && expiry > Number(now);
}

function hasValidAdminCredentials(username, password, expectedUsername, expectedPassword) {
  if (
    typeof username !== "string"
    || typeof password !== "string"
    || typeof expectedUsername !== "string"
    || typeof expectedPassword !== "string"
    || expectedPassword.length === 0
  ) {
    return false;
  }
  return username.trim().toLowerCase() === expectedUsername.trim().toLowerCase()
    && password === expectedPassword;
}

module.exports = {
  createAdminUnlockExpiry,
  getAdminTimeoutMinutes,
  hasValidAdminCredentials,
  isAdminUnlockActive,
};
