function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function calculateCreditNoteAmounts(document) {
  const items = asArray(document?.items?.item);
  if (items.length === 0) {
    throw new RangeError("Dobropis musí obsahovať aspoň jednu položku.");
  }

  let subtotal = 0;
  let vatTotal = 0;
  let discountTotal = 0;
  for (const [index, item] of items.entries()) {
    const quantity = Number(item?.quantity);
    const price = Number(item?.price);
    const discount = Number(item?.discount || 0);
    const vatRate = Number(item?.vat || 0);
    if (!Number.isFinite(quantity) || quantity <= 0
      || !Number.isFinite(price) || price < 0
      || !Number.isFinite(discount) || discount < 0 || discount > 100
      || !Number.isFinite(vatRate) || vatRate < 0) {
      throw new RangeError(`Položka ${index + 1} dobropisu má neplatné hodnoty.`);
    }

    const lineSubtotal = quantity * price * (1 - discount / 100);
    discountTotal += quantity * price * (discount / 100);
    subtotal += lineSubtotal;
    vatTotal += lineSubtotal * vatRate / 100;
  }

  const roundedSubtotal = Math.round(subtotal * 100) / 100;
  const roundedVatTotal = Math.round(vatTotal * 100) / 100;
  return {
    subtotal: roundedSubtotal,
    vatTotal: roundedVatTotal,
    discountTotal: Math.round(discountTotal * 100) / 100,
    total: roundedSubtotal + roundedVatTotal,
  };
}

function calculateCreditNoteTotal(document) {
  return calculateCreditNoteAmounts(document).total;
}

function validateCreditNote(source, creditNote, existingCreditNotes = []) {
  if (String(source?.docType || "").toUpperCase() !== "PP") {
    throw new RangeError("Dobropis možno vytvoriť iba k lokálnej vyúčtovacej faktúre.");
  }
  if (source.remoteId) {
    throw new RangeError("K faktúre synchronizovanej s Fakturuj.si nemožno vytvoriť lokálny dobropis.");
  }
  if (String(source.companyId) !== String(creditNote?.companyId)
    || String(source.clientId) !== String(creditNote?.clientId)) {
    throw new RangeError("Dobropis musí patriť k rovnakej firme a odberateľovi ako pôvodná faktúra.");
  }
  if (String(source.remoteStatus || "").toUpperCase() === "CANCELED") {
    throw new RangeError("K stornovanej faktúre nemožno vytvoriť dobropis.");
  }

  const sourceTotal = calculateCreditNoteTotal(source);
  const creditAmounts = calculateCreditNoteAmounts(creditNote);
  const creditTotal = creditAmounts.total;
  const alreadyCredited = existingCreditNotes.reduce(
    (total, existing) => total + calculateCreditNoteTotal(existing),
    0,
  );
  const remaining = Math.max(0, Math.round((sourceTotal - alreadyCredited) * 100) / 100);
  if (creditTotal <= 0) {
    throw new RangeError("Suma dobropisu musí byť vyššia ako 0 €.");
  }
  if (creditTotal > remaining + 0.001) {
    throw new RangeError(`Suma dobropisu presahuje zostávajúcu sumu ${remaining.toFixed(2)} €.`);
  }

  return {
    sourceTotal,
    alreadyCredited: Math.round(alreadyCredited * 100) / 100,
    creditTotal,
    remainingAfter: Math.max(0, Math.round((remaining - creditTotal) * 100) / 100),
    ...creditAmounts,
  };
}

module.exports = { calculateCreditNoteAmounts, calculateCreditNoteTotal, validateCreditNote };
