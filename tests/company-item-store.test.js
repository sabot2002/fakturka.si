const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createCompanyItemStore } = require("../companyItemStore");

test("keeps company catalogs independent and seeds each from the legacy catalog", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "company-items-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const legacyPath = path.join(directory, "items.json");
  fs.writeFileSync(legacyPath, JSON.stringify([{ _id: "item-1", "Názov *": "Položka" }]));

  const store = createCompanyItemStore({
    directory: path.join(directory, "companies"),
    legacyPath,
  });

  const firstCompanyItems = store.read("company-1");
  const secondCompanyItems = store.read("company-2");
  firstCompanyItems[0]["Názov *"] = "Upravené pre prvú firmu";
  store.write("company-1", firstCompanyItems);

  assert.equal(store.read("company-1")[0]["Názov *"], "Upravené pre prvú firmu");
  assert.equal(store.read("company-2")[0]["Názov *"], "Položka");
});
