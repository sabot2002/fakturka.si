const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createNumberingSequence,
  getCounterAfterDelete,
  getNextSequenceValue,
  normalizeAccountingYear,
} = require("../documentNumbering");

test("formats and parses a yearly prefixed document number", () => {
  const numbering = createNumberingSequence("ZP", "2026-12-04", {});

  assert.equal(numbering.formatNumber(5), "ZP260005");
  assert.equal(numbering.extract("ZP260004"), 4);
  assert.equal(numbering.extract("ZP250004"), null);
});

test("matches configured formats with date suffixes", () => {
  const numbering = createNumberingSequence("DP", "2026-12-04", {
    numbering_dp: { prefix: "CN", format: "CCCC/YYYY" },
  });

  assert.equal(numbering.formatNumber(13), "CN0013/2026");
  assert.equal(numbering.extract("CN0013/2026"), 13);
  assert.equal(numbering.extract("CN0013/2025"), null);
});

test("uses the selected accounting year while keeping the issue date month and day", () => {
  const numbering = createNumberingSequence("PP", "2027-01-03", {
    accountingYear: 2026,
    numbering_pp: { prefix: "PP", format: "YYMMCCCC" },
  });

  assert.equal(numbering.year, "2026");
  assert.equal(numbering.formatNumber(12), "PP26010012");
});

test("validates the accounting year and defaults it from the issue date", () => {
  assert.equal(normalizeAccountingYear(undefined, 2027), "2027");
  assert.equal(normalizeAccountingYear("2026"), "2026");
  assert.throws(() => normalizeAccountingYear("2026.5"), /celé číslo/);
  assert.throws(() => normalizeAccountingYear(1899), /1900 do 9999/);
});

test("reuses a deleted final number without renumbering later documents", () => {
  const numbering = createNumberingSequence("CP", "2026-12-04", {});
  const counterAfterDelete = getCounterAfterDelete(4, 3);

  assert.equal(numbering.formatNumber(getNextSequenceValue(3, counterAfterDelete)), "CP260004");
  assert.equal(getCounterAfterDelete(5, 5), 5);
  assert.equal(numbering.formatNumber(getNextSequenceValue(5, 5)), "CP260006");
});
