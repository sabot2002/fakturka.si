const assert = require("node:assert/strict");
const test = require("node:test");
const { buildFakturujDocumentNote } = require("../fakturujDocumentNote");

test("formats local document references as labeled Fakturuj.si note lines", () => {
  assert.equal(
    buildFakturujDocumentNote({
      jobName: "  Rekonštrukcia podkrovia  ",
      pbsReportNumber: " PBS 26/019 ",
      note: "Text poznámky sa pri tejto synchronizácii nahrádza.",
    }),
    "Názov zákazky: Rekonštrukcia podkrovia\nČíslo PBS správy: PBS 26/019",
  );
});

test("creates only the note line for a populated local reference", () => {
  assert.equal(
    buildFakturujDocumentNote({ jobName: "", pbsReportNumber: "PBS 26/019" }),
    "Číslo PBS správy: PBS 26/019",
  );
  assert.equal(buildFakturujDocumentNote({}), "");
});
