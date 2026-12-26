function normalizeCompanyIds(companyIds) {
  if (!Array.isArray(companyIds)) return [];
  return [...new Set(companyIds.map((id) => String(id).trim()).filter(Boolean))];
}

function getUserCompanyIds(user, settings) {
  if (!user?.key) return [];
  return normalizeCompanyIds(settings?.users?.[user.key]?.allowedCompanyIds);
}

function canAccessCompany(user, settings, companyId, isAdministrator = false) {
  if (isAdministrator) return true;
  return getUserCompanyIds(user, settings).includes(String(companyId));
}

function filterCompaniesForUser(companies, user, settings, isAdministrator = false) {
  if (isAdministrator) return companies;
  const allowedIds = new Set(getUserCompanyIds(user, settings));
  return companies.filter((company) => allowedIds.has(String(company.id)));
}

function canAccessClient(client, allowedCompanyIds, isAdministrator = false) {
  if (isAdministrator) return true;
  const clientCompanyIds = normalizeCompanyIds(client?.allowedCompanies);
  if (clientCompanyIds.length === 0) return allowedCompanyIds.length > 0;
  return clientCompanyIds.some((id) => allowedCompanyIds.includes(id));
}

module.exports = {
  canAccessClient,
  canAccessCompany,
  filterCompaniesForUser,
  getUserCompanyIds,
  normalizeCompanyIds,
};
