const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { dashboardTabForDocumentType } = require("../public/dashboardPreferences");

function loadQuotationScripts({ includeApi = false } = {}) {
  const clientSearch = { value: "" };
  const context = {
    URLSearchParams,
    console,
    setTimeout: () => 0,
    document: {
      addEventListener: () => {},
      getElementById: (id) => id === "clientSearch" ? clientSearch : null,
    },
    window: { addEventListener: () => {} },
  };
  vm.createContext(context);
  const fileNames = ["quotation_main.js", "quotation_ui.js"];
  if (includeApi) fileNames.push("quotation_api.js");
  for (const fileName of fileNames) {
    vm.runInContext(
      fs.readFileSync(path.join(__dirname, "../public", fileName), "utf8"),
      context,
    );
  }
  return context;
}

test("quotation editor escapes untrusted HTML for use in markup attributes", () => {
  const context = loadQuotationScripts();

  assert.equal(
    context.escapeHtml(`<img src=x onerror="alert('x')">&`),
    "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;",
  );
});

test("shows the matching document reference field for each document type", () => {
  const context = loadQuotationScripts();
  const elements = Object.fromEntries([
    "documentReferenceRow",
    "jobNameGroup",
    "pbsReportNumberGroup",
  ].map((id) => [id, { style: {} }]));
  context.document = { getElementById: (id) => elements[id] || null };

  vm.runInContext('docType = "CP"; updateDocumentReferenceFields();', context);
  assert.equal(elements.documentReferenceRow.style.display, "flex");
  assert.equal(elements.jobNameGroup.style.display, "");
  assert.equal(elements.pbsReportNumberGroup.style.display, "none");

  vm.runInContext('docType = "VF"; updateDocumentReferenceFields();', context);
  assert.equal(elements.documentReferenceRow.style.display, "flex");
  assert.equal(elements.jobNameGroup.style.display, "none");
  assert.equal(elements.pbsReportNumberGroup.style.display, "");

  vm.runInContext('docType = "DP"; updateDocumentReferenceFields();', context);
  assert.equal(elements.documentReferenceRow.style.display, "none");
});

test("allocates a new unique draft number for each document type", () => {
  const context = loadQuotationScripts();
  const storage = Object.assign(Object.create({
    getItem(key) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
    setItem(key, value) {
      this[key] = String(value);
    },
  }), {
    draft_cp_10: "{}",
    draft_cp_2: "{}",
    draft_zp_7: "{}",
    next_draft_num: "4",
    next_draft_zp: "2",
  });

  assert.equal(context.allocateDraftNumber("CP", storage), "11");
  assert.equal(storage.next_draft_num, "12");
  assert.equal(context.allocateDraftNumber("CP", storage), "12");
  assert.equal(context.allocateDraftNumber("ZP", storage), "8");
  assert.equal(context.allocateDraftNumber("PP", storage), "1");
});

test("saves a new draft's selected parties, dates, and edited line items", () => {
  const context = loadQuotationScripts({ includeApi: true });
  const values = new Map([["next_draft_num", "3"]]);
  const storage = {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  const rowValues = {
    ".item-code": "SVC",
    ".item-desc": "Servis",
    ".item-qty": "2",
    ".item-unit": "hod",
    ".item-price": "45",
    ".item-discount": "5",
    ".item-vat": "23",
  };
  const row = {
    classList: { contains: () => false },
    dataset: {},
    querySelector: (selector) => ({ value: rowValues[selector] }),
  };
  const elements = {
    companySelect: { value: "firm-1" },
    clientSelect: { value: "client-1" },
    issueDate: { value: "2026-12-28" },
    deliveryDate: { value: "2026-12-28" },
    validUntil: { value: "2027-01-12" },
    jobName: { value: "Rekonštrukcia podkrovia" },
    pbsReportNumber: { value: "PBS 26/019" },
    showFinalRecipient: { checked: false },
    remoteStatusSelect: { value: "CREATED" },
    autosaveMsg: { style: {} },
  };
  context.localStorage = storage;
  context.document = {
    getElementById: (id) => elements[id] || null,
    querySelectorAll: () => [row],
  };
  vm.runInContext(
    'currentDraftNum = "3"; docType = "CP"; currentSavedId = null;',
    context,
  );

  context.saveDraft();

  const draft = JSON.parse(values.get("draft_cp_3"));
  assert.equal(draft.companyId, "firm-1");
  assert.equal(draft.clientId, "client-1");
  assert.equal(draft.issueDate, "2026-12-28");
  assert.equal(draft.validUntil, "2027-01-12");
  assert.equal(draft.jobName, "Rekonštrukcia podkrovia");
  assert.equal(draft.pbsReportNumber, "");
  assert.equal(draft.items[0].desc, "Servis");
  assert.equal(draft.items[0].qty, "2");
  assert.equal(draft.items[0].price, "45");
  assert.equal(values.get("next_draft_num"), "4");
});

test("company filtering includes shared clients and only assigned company clients", () => {
  const context = loadQuotationScripts();
  vm.runInContext(`allClients = [
    { id: "shared", allowedCompanies: [] },
    { id: "assigned", allowedCompanies: ["company-a"] },
    { id: "other", allowedCompanies: ["company-b"] }
  ];`, context);

  context.filterClientsForCompany("company-a");

  assert.deepEqual(
    Array.from(vm.runInContext("currentAllowedClients.map((client) => client.id)", context)),
    ["shared", "assigned"],
  );
});

test("returns to the dashboard tab matching the current document type", () => {
  const context = loadQuotationScripts();
  context.window.dashboardTabForDocumentType = dashboardTabForDocumentType;
  context.window.location = {};
  vm.runInContext('docType = "VF";', context);

  assert.equal(context.returnToDocumentList(), false);
  assert.equal(context.window.location.href, "/dashboard.html?tab=PP");
});
