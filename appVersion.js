function nextAppVersion(version) {
  const match = /^(\d+)\.(\d{2,})$/.exec(String(version).trim());
  if (!match) throw new Error(`Neplatná verzia aplikácie: ${version}`);

  const nextMinor = Number(match[2]) + 1;
  return `${match[1]}.${String(nextMinor).padStart(2, "0")}`;
}

module.exports = { nextAppVersion };
