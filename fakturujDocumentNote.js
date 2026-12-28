function buildFakturujDocumentNote(document = {}) {
  const lines = [];
  const jobName = String(document.jobName || "").trim();
  const pbsReportNumber = String(document.pbsReportNumber || "").trim();

  if (jobName) lines.push(`Názov zákazky: ${jobName}`);
  if (pbsReportNumber) lines.push(`Číslo PBS správy: ${pbsReportNumber}`);

  return lines.join("\n");
}

module.exports = { buildFakturujDocumentNote };
