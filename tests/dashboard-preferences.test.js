const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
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
  assert.match(dashboardHtml, /const expenseDraftCompanyId = routeParams\.has\("expenseDraft"\)\s*\?\s*routeParams\.get\("companyId"\)/);
  assert.match(dashboardHtml, /const tabOverride = routeParams\.has\("expenseDraft"\)\s*\?\s*"expenses"/);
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

test("reloads documents for the selected company and ignores stale responses", async () => {
  const dashboardHtml = fs.readFileSync(
    path.join(__dirname, "..", "public", "dashboard.html"),
    "utf8",
  );
  const loadDocumentsSource = dashboardHtml.match(
    /      async function loadDocuments\(\) \{[\s\S]*?\n      \}\n\n      function filterDocs/,
  )?.[0];
  assert.ok(loadDocumentsSource, "dashboard must define its document reload function");

  const companySelect = { value: "firm-a" };
  const yearSelect = { value: "2026" };
  const tbody = { replaceChildren() {} };
  const requests = [];
  const context = {
    URLSearchParams,
    document: {
      getElementById(id) {
        if (id === "globalCompanySelect") return companySelect;
        if (id === "globalYearSelect") return yearSelect;
        if (id === "documentsBody") return tbody;
        throw new Error(`Unexpected element: ${id}`);
      },
      createElement() {
        return { appendChild() {}, textContent: "", colSpan: 0 };
      },
    },
    fetch(url) {
      if (url === "/api/clients") {
        return Promise.resolve({ ok: true, json: async () => [] });
      }
      return new Promise((resolve) => requests.push({ url, resolve }));
    },
    console,
    renderTable() {},
    allDocs: [],
    allClients: [],
    documentLoadSequence: 0,
  };
  vm.runInNewContext(
    `${loadDocumentsSource.replace(/\n\n      function filterDocs$/, "")}; globalThis.runLoadDocuments = loadDocuments;`,
    context,
  );

  const firstLoad = context.runLoadDocuments();
  companySelect.value = "firm-b";
  const secondLoad = context.runLoadDocuments();
  const requestedCompanies = requests.map(({ url }) => new URL(url, "http://localhost").searchParams.get("companyId"));
  assert.deepEqual(requestedCompanies, ["firm-a", "firm-b"]);

  const response = (number) => ({
    ok: true,
    json: async () => [{ number }],
  });
  requests[1].resolve(response("firm-b"));
  await secondLoad;
  requests[0].resolve(response("firm-a"));
  await firstLoad;
  assert.equal(context.allDocs[0].number, "firm-b");
});
