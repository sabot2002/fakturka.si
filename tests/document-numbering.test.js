const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createNumberingSequence,
  getCounterAfterDelete,
  getNextSequenceValue,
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

test("reuses a deleted final number without renumbering later documents", () => {
  const numbering = createNumberingSequence("CP", "2026-12-04", {});
  const counterAfterDelete = getCounterAfterDelete(4, 3);

  assert.equal(numbering.formatNumber(getNextSequenceValue(3, counterAfterDelete)), "CP260004");
  assert.equal(getCounterAfterDelete(5, 5), 5);
  assert.equal(numbering.formatNumber(getNextSequenceValue(5, 5)), "CP260006");
});
