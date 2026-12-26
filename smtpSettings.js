function getSmtpSettings(companySettings, useAccountant = false, decryptPassword = (value) => value) {
  const prefix = useAccountant ? "accountantSmtp" : "smtp";
  const user = companySettings[`${prefix}User`];
  const pass = decryptPassword(companySettings[`${prefix}Pass`]);
  const host = companySettings[`${prefix}Host`];
  if (!host || !user || !pass) return null;

  return {
    host,
    port: companySettings[`${prefix}Port`] || 465,
    user,
    pass,
    from: companySettings[`${prefix}From`] || user,
  };
}

module.exports = { getSmtpSettings };
