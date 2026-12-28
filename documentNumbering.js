function createNumberingSequence(type, issueDateStr, companySettings = {}) {
  const formatConfig = companySettings[`numbering_${type.toLowerCase()}`]
    || { format: "YYCCCC", prefix: type };
  const prefix = formatConfig.prefix || "";
  const format = formatConfig.format || "YYCCCC";
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(issueDateStr);
  const date = dateMatch
    ? new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]))
    : new Date();
  const resolvedFormat = format
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/YY/g, String(date.getFullYear()).slice(-2))
    .replace(/MM/g, String(date.getMonth() + 1).padStart(2, "0"))
    .replace(/DD/g, String(date.getDate()).padStart(2, "0"));
  const formatWithCounter = /C+/.test(resolvedFormat) ? resolvedFormat : `${resolvedFormat}CCC`;
  const counterMatch = formatWithCounter.match(/C+/);
  const counterLength = counterMatch[0].length;
  const counterIndex = formatWithCounter.indexOf(counterMatch[0]);
  const counterPrefix = formatWithCounter.slice(0, counterIndex);
  const counterSuffix = formatWithCounter.slice(counterIndex + counterLength);
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  return {
    year: String(date.getFullYear()),
    prefix,
    pattern: new RegExp(
      `^${escapeRegExp(prefix)}${escapeRegExp(counterPrefix)}(\\d{${counterLength}})${escapeRegExp(counterSuffix)}$`,
    ),
    extract(value) {
      const match = String(value || "").match(this.pattern);
      return match ? Number(match[1]) : null;
    },
    formatNumber(value) {
      return `${prefix}${counterPrefix}${String(value).padStart(counterLength, "0")}${counterSuffix}`;
    },
  };
}

function getNextSequenceValue(highestExisting, currentCounter) {
  return Math.max(highestExisting, currentCounter) + 1;
}

function getCounterAfterDelete(currentCounter, highestRemaining) {
  return Math.min(currentCounter, highestRemaining);
}

module.exports = {
  createNumberingSequence,
  getNextSequenceValue,
  getCounterAfterDelete,
};
