const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  dashboardTabs,
  normalizeDashboardPreferences,
} = require("../public/dashboardPreferences");

test("normalizes dashboard defaults and exposes every dashboard tab", () => {
  assert.deepEqual(
    normalizeDashboardPreferences(
      { dashboardDefaultCompanyId: "firm-1", dashboardDefaultTab: "expenses" },
      { allowedCompanyIds: ["firm-1"] },
    ),
    { dashboardDefaultCompanyId: "firm-1", dashboardDefaultTab: "expenses" },
  );
  assert.equal(dashboardTabs.length, 7);
  assert.equal(dashboardTabs[0].id, "all");
  assert.equal(dashboardTabs.at(-1).id, "expenses");

  const dashboardHtml = fs.readFileSync(
    path.join(__dirname, "..", "public", "dashboard.html"),
    "utf8",
  );
  const renderedTabIds = [...dashboardHtml.matchAll(/data-dashboard-tab="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(renderedTabIds, dashboardTabs.map((tab) => tab.id));
});

test("rejects inaccessible companies and unknown dashboard tabs", () => {
  assert.throws(
    () => normalizeDashboardPreferences(
      { dashboardDefaultCompanyId: "firm-2" },
      { allowedCompanyIds: ["firm-1"] },
    ),
    (error) => error.status === 403,
  );
  assert.throws(
    () => normalizeDashboardPreferences(
      { dashboardDefaultTab: "unknown" },
      { allowAnyCompany: true },
    ),
    (error) => error.status === 400,
  );
});
