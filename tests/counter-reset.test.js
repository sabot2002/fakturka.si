const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  clearLegacyCounterForSequence,
  clearLegacyCountersForCompany,
  getCompanyScopedLegacyCounterEntries,
} = require("../appDataStore");

test("keeps legacy counters company-scoped and ignores old global counters", () => {
  assert.deepEqual(getCompanyScopedLegacyCounterEntries({
    PP: 9,
    "company-1": { PP: 1 },
    "company-2": { PP: 0 },
  }), [
    { companyId: "company-1", documentType: "PP", lastNumber: 1 },
    { companyId: "company-2", documentType: "PP", lastNumber: 0 },
  ]);
});

test("clears legacy counters for the selected company without changing other company counters", (context) => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-counters-"));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const counterPath = path.join(dataDirectory, "counter.json");
  fs.writeFileSync(counterPath, JSON.stringify({
    CP: 8,
    ZP: 4,
    "company-1": { CP: 6, ZP: 4 },
    "company-2": { CP: 12, ZP: 10 },
  }));

  assert.equal(clearLegacyCountersForCompany(dataDirectory, "company-1"), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(counterPath, "utf8")), {
    "company-2": { CP: 12, ZP: 10 },
  });
});

test("clears only the selected company's legacy counter for one sequence", (context) => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fakturka-counters-"));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const counterPath = path.join(dataDirectory, "counter.json");
  fs.writeFileSync(counterPath, JSON.stringify({
    CP: 8,
    ZP: 4,
    "company-1": { CP: 6, ZP: 4 },
    "company-2": { CP: 12, ZP: 10 },
  }));

  assert.equal(clearLegacyCounterForSequence(dataDirectory, "company-1", "CP"), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(counterPath, "utf8")), {
    ZP: 4,
    "company-1": { ZP: 4 },
    "company-2": { CP: 12, ZP: 10 },
  });
});
