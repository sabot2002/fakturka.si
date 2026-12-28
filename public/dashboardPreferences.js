const dashboardTabs = Object.freeze([
  { id: "all", label: "Všetky", view: "documents", filter: "all" },
  { id: "CP", label: "Cenové ponuky", view: "documents", filter: "CP" },
  { id: "ZP", label: "Zálohové faktúry", view: "documents", filter: "ZP" },
  { id: "PP", label: "Vyúčtovacie faktúry", view: "documents", filter: "PP" },
  { id: "DP", label: "Dobropisy", view: "documents", filter: "DP" },
  { id: "DDP", label: "Daňové doklady k platbám", view: "documents", filter: "DDP" },
  { id: "expenses", label: "Náklady / Prijaté faktúry", view: "expenses" },
].map((tab) => Object.freeze(tab)));

function normalizeDashboardPreferences(preferences, {
  allowedCompanyIds = [],
  allowAnyCompany = false,
} = {}) {
  const dashboardDefaultCompanyId = String(preferences?.dashboardDefaultCompanyId || "").trim();
  const dashboardDefaultTab = String(preferences?.dashboardDefaultTab || "all");
  const allowedIds = new Set(allowedCompanyIds.map(String));

  if (dashboardDefaultCompanyId && !allowAnyCompany && !allowedIds.has(dashboardDefaultCompanyId)) {
    throw Object.assign(new Error("Predvolená firma nie je používateľovi pridelená."), { status: 403 });
  }
  if (!dashboardTabs.some((tab) => tab.id === dashboardDefaultTab)) {
    throw Object.assign(new Error("Vybraná predvolená záložka neexistuje."), { status: 400 });
  }

  return { dashboardDefaultCompanyId, dashboardDefaultTab };
}

function dashboardTabForDocumentType(docType) {
  switch (String(docType || "").toUpperCase()) {
    case "CP":
      return "CP";
    case "ZP":
      return "ZP";
    case "PP":
    case "VF":
      return "PP";
    case "DP":
      return "DP";
    case "DDP":
      return "DDP";
    default:
      return "all";
  }
}

if (typeof window !== "undefined") window.dashboardTabs = dashboardTabs;
if (typeof window !== "undefined") window.dashboardTabForDocumentType = dashboardTabForDocumentType;
if (typeof module !== "undefined" && module.exports) {
  module.exports = { dashboardTabs, dashboardTabForDocumentType, normalizeDashboardPreferences };
}
