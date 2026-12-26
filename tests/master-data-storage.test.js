const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeCatalogPrices,
  partitionRemoteIds,
  pickMetadata,
  restoreRecord,
} = require("../appDataStore");

test("keeps company and client metadata separate from normalized fields", () => {
  assert.deepStrictEqual(
    pickMetadata({
      id: "client-1",
      name: "Tibor Novák",
      email: "tibor@example.test",
      customFlag: true,
    }, new Set(["id", "name", "email"])),
    { customFlag: true },
  );
});

test("restores normalized columns over metadata and retains the record ID", () => {
  const record = restoreRecord({
    id: "company-1",
    name: "Nový názov",
    ico: "123",
    metadata: JSON.stringify({ name: "Starý názov", other: "value" }),
  }, {
    name: "name",
    ico: "ico",
  });

  assert.deepStrictEqual(record, {
    name: "Nový názov",
    other: "value",
    ico: "123",
    id: "company-1",
  });
});

test("stores per-company Fakturuj IDs separately and preserves legacy IDs", () => {
  const result = partitionRemoteIds({
    "company-1": { client: "remote-1" },
    legacyClientId: "remote-legacy",
  });

  assert.deepStrictEqual(result.companyRemoteIds, [
    ["company-1", { client: "remote-1" }],
  ]);
  assert.deepStrictEqual(JSON.parse(result.legacyRemoteIds), {
    legacyClientId: "remote-legacy",
  });
});

test("normalizes catalog prices by currency and supports legacy EUR price fields", () => {
  assert.deepStrictEqual(normalizeCatalogPrices({
    Ceny: {
      EUR: { price: 12.5, vatRate: 20 },
      CZK: { price: 305, vatRate: 21 },
    },
  }), [
    ["EUR", { price: 12.5, vatRate: 20 }],
    ["CZK", { price: 305, vatRate: 21 }],
  ]);
  assert.deepStrictEqual(normalizeCatalogPrices({
    "Cena bez DPH *": 5,
    "DPH %": 0,
  }), [["EUR", { price: 5, vatRate: 0 }]]);
});
