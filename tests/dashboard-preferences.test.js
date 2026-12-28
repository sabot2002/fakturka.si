const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  dashboardTabs,
  dashboardTabForDocumentType,
  dashboardDocumentColumn,
  dashboardDocumentColumnValue,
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
  const quotationHtml = fs.readFileSync(
    path.join(__dirname, "..", "public", "quotation.html"),
    "utf8",
  );
  const renderedTabIds = [...dashboardHtml.matchAll(/data-dashboard-tab="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(renderedTabIds, dashboardTabs.map((tab) => tab.id));
  assert.ok(
    quotationHtml.indexOf('<script src="/dashboardPreferences.js"></script>')
      < quotationHtml.indexOf('<script src="/quotation_ui.js"></script>'),
    "the editor must load the document-to-tab mapping before its return handler",
  );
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

test("maps document types to their corresponding dashboard tabs", () => {
  assert.equal(dashboardTabForDocumentType("CP"), "CP");
  assert.equal(dashboardTabForDocumentType("ZP"), "ZP");
  assert.equal(dashboardTabForDocumentType("PP"), "PP");
  assert.equal(dashboardTabForDocumentType("VF"), "PP");
  assert.equal(dashboardTabForDocumentType("DP"), "DP");
  assert.equal(dashboardTabForDocumentType("DDP"), "DDP");
  assert.equal(dashboardTabForDocumentType("unknown"), "all");
});

test("selects the document reference column by dashboard tab", () => {
  assert.equal(dashboardDocumentColumn("CP").label, "Názov zákazky");
  assert.equal(dashboardDocumentColumn("ZP").label, "Číslo PBS správy");
  assert.equal(dashboardDocumentColumn("PP").label, "Číslo PBS správy");
  assert.equal(dashboardDocumentColumn("all").mode, "mixed");
  assert.equal(dashboardDocumentColumn("DP"), null);
  assert.equal(
    dashboardDocumentColumnValue({ docType: "CP", jobName: "Zateplenie" }, "mixed"),
    "Zateplenie",
  );
  assert.equal(
    dashboardDocumentColumnValue({ docType: "VF", pbsReportNumber: "PBS 26/019" }, "mixed"),
    "PBS 26/019",
  );
});
