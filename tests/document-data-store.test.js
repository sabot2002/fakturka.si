const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildDocumentMetadata,
  mapItemRow,
  parseGroupedItems,
  saveDocumentSnapshots,
  toIsoString,
} = require("../documentDataStore");
const { parseImageDataUri } = require("../mediaAssetStore");

test("stores only document extensions in metadata", () => {
  const metadata = buildDocumentMetadata({
    companySnapshot: { name: "Firma" },
    clientSnapshot: { name: "Klient" },
    items: { item: [{ description: "Práca" }] },
    number: "CP-1",
    jobName: "Rekonštrukcia podkrovia",
    pbsReportNumber: "PBS 26/019",
    summary: {
      subtotal: "10.00 €",
      discountTotal: "0.00 €",
      vatTotal: "2.30 €",
      grandTotal: "12.30 €",
      advanceRequested: "5.00 €",
    },
    customFlag: true,
  });

  assert.deepStrictEqual(metadata, {
    customFlag: true,
    jobName: "Rekonštrukcia podkrovia",
    pbsReportNumber: "PBS 26/019",
    summary: { advanceRequested: "5.00 €" },
  });
});

test("persists issuer contact details in document snapshots", async () => {
  const queries = [];
  const connection = {
    async execute(sql, values) {
      queries.push({ sql, values });
      return [[], []];
    },
  };
  await saveDocumentSnapshots(connection, "document-1", {
    contactPerson: "Anna",
    contactEmail: "anna@example.test",
    contactPhone: "+421900000000",
  }, {});

  const insert = queries.find(({ sql }) => sql.includes("INSERT INTO document_company_snapshots"));
  const columns = insert.sql.match(/document_company_snapshots \(([^)]+)\)/)[1]
    .split(", ");
  const saved = Object.fromEntries(columns.map((column, index) => [column, insert.values[index]]));
  assert.equal(saved.contact_person, "Anna");
  assert.equal(saved.contact_email, "anna@example.test");
  assert.equal(saved.contact_phone, "+421900000000");
});

test("parses grouped component data in legacy and current formats", () => {
  const items = [{ code: "A", desc: "Prvá", qty: 2, price: 4 }];
  assert.deepStrictEqual(parseGroupedItems(JSON.stringify(items)), items);
  assert.deepStrictEqual(parseGroupedItems({ item: items }), items);
});

test("maps grouped line items from typed columns and component rows", () => {
  const item = mapItemRow({
    code: "G",
    description: "Skupina",
    quantity: "1.0000",
    unit: "ks",
    unit_price: "10.000000",
    discount_percent: "0.0000",
    vat_rate: "23.0000",
    line_total: "12.30",
    is_grouped: 1,
  }, [{
    code: "A",
    description: "Prvá položka",
    quantity: "2.0000",
    unit: "ks",
    unit_price: "5.000000",
    discount_percent: "0.0000",
    vat_rate: "23.0000",
    line_total: "12.30",
    display_total: "12.30 €",
  }]);

  assert.deepStrictEqual(item, {
    code: "G",
    description: "Skupina",
    quantity: 1,
    unit: "ks",
    price: 10,
    discount: 0,
    vat: 23,
    total: "12.30 €",
    isGrouped: true,
    originalItems: [{
      code: "A",
      desc: "Prvá položka",
      qty: 2,
      unit: "ks",
      price: 5,
      discount: 0,
      vat: 23,
      total: "12.30 €",
    }],
  });
});

test("formats normalized item totals using the document currency", () => {
  const item = mapItemRow({
    description: "Service",
    quantity: "1.0000",
    unit: "ks",
    unit_price: "10.000000",
    discount_percent: "0.0000",
    vat_rate: "0.0000",
    line_total: "10.00",
    is_grouped: 0,
  }, [], "USD");

  assert.equal(item.total, "10.00 USD");
});

test("interprets database DATETIME strings as UTC", () => {
  assert.equal(toIsoString("2026-12-05 15:10:00"), "2026-12-05T15:10:00.000Z");
});

test("stores image data as a deterministic binary asset", () => {
  const image = `data:image/png;base64,${Buffer.from("test image").toString("base64")}`;
  const parsed = parseImageDataUri(image);
  assert.equal(parsed.mimeType, "image/png");
  assert.equal(parsed.content.toString(), "test image");
  assert.equal(parsed.assetHash, parseImageDataUri(image).assetHash);
  assert.throws(() => parseImageDataUri("data:text/plain;base64,dGVzdA=="));
});
