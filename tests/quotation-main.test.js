const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadQuotationScripts() {
  const clientSearch = { value: "" };
  const context = {
    URLSearchParams,
    document: {
      addEventListener: () => {},
      getElementById: (id) => id === "clientSearch" ? clientSearch : null,
    },
    window: { addEventListener: () => {} },
  };
  vm.createContext(context);
  for (const fileName of ["quotation_main.js", "quotation_ui.js"]) {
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
