function toEpoch(value, label, required = false) {
  if (value == null || value === "") {
    if (required) throw new RangeError(`${label} dobropisu chýba.`);
    return null;
  }
  const timestamp = new Date(value).getTime();
  if (!Number.isSafeInteger(timestamp)) {
    throw new RangeError(`${label} dobropisu nie je platný.`);
  }
  return timestamp;
}

function buildFakturujCreditNotePayload({
  document,
  sourceInvoiceId,
  items,
  note,
}) {
  if (!/^[0-9a-f]{24}$/i.test(String(sourceInvoiceId || ""))) {
    throw new RangeError("Pôvodná faktúra nie je synchronizovaná s Fakturuj.si.");
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new RangeError("Dobropis musí obsahovať aspoň jednu položku.");
  }

  const issueDate = toEpoch(document.issueDate, "Dátum vystavenia", true);
  const deliveryDate = toEpoch(document.deliveryDate, "Dátum dodania");
  const dueDate = toEpoch(document.validUntil, "Dátum splatnosti");

  return {
    invoiceId: String(sourceInvoiceId),
    currency: document.currency || "EUR",
    creditNoteNumber: String(document.number || ""),
    items,
    issueDate,
    deliveryDate: deliveryDate ?? issueDate,
    ...(dueDate == null ? {} : { dueDate }),
    note: String(note || ""),
    peppolHoldAutoSend: true,
  };
}

module.exports = { buildFakturujCreditNotePayload };
