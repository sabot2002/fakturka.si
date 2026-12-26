(() => {
  const dialog = document.getElementById("advancePaymentDialog");
  const form = document.getElementById("advancePaymentForm");
  if (!dialog || !form) return;

  const amountInput = document.getElementById("advancePaymentAmountInput");
  const dateInput = document.getElementById("advancePaymentDateInput");
  const submitButton = form.querySelector('button[type="submit"]');
  const cancelButton = form.querySelector('button[type="button"]');
  let activeCheckbox = null;
  let successCallback = null;

  form.addEventListener("input", () => {
    delete form.dataset.requestId;
  });

  dialog.addEventListener("close", () => {
    if (activeCheckbox && dialog.dataset.saved !== "true") activeCheckbox.checked = false;
    activeCheckbox = null;
    dialog.dataset.saved = "false";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const documentId = document.getElementById("advancePaymentDocumentId").value;
    const amount = Number(amountInput.value);
    if (!documentId || !Number.isFinite(amount) || amount <= 0 || !dateInput.value) {
      alert("Zadajte platnú sumu a dátum prijatia platby.");
      return;
    }

    submitButton.disabled = true;
    cancelButton.disabled = true;
    submitButton.textContent = "Ukladám...";
    try {
      const requestId = form.dataset.requestId
        || (window.crypto?.randomUUID
          ? window.crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
      form.dataset.requestId = requestId;
      const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          paymentDate: dateInput.value,
          requestId,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        const retryNote = data.retryWithSameRequestId
          ? " Zopakujte pokus bez zmeny sumy ani dátumu."
          : "";
        throw new Error(`${data.error || "Platbu sa nepodarilo zaevidovať."}${retryNote}`);
      }

      dialog.dataset.saved = "true";
      dialog.close();
      const documentMessage = data.paymentSynchronized
        ? data.remoteTaxDocumentMayExist
          ? "Úhrada je synchronizovaná s Fakturuj.si. Podľa nastavenia firmy tam môže byť vystavený DDP; aplikácia nevytvorí druhý lokálny doklad."
          : "Úhrada je synchronizovaná s Fakturuj.si."
        : data.taxDocumentNumber
          ? `Vystavený daňový doklad: ${data.taxDocumentNumber}.`
          : data.taxDocumentPending
            ? "DDP sa nevystavil automaticky. Vystavte ho ručne z histórie platieb zálohovej faktúry do 15 dní od prijatia platby."
            : "DDP sa nevystavil; daňový doklad k prijatej zálohe vystavujeme iba platiteľovi DPH.";
      alert(`Platba ${Number(data.paidTotal).toFixed(2)} € je zaevidovaná. Zostáva ${Number(data.remainingAmount).toFixed(2)} €. ${documentMessage}`);
      if (successCallback) await successCallback(data);
    } catch (error) {
      alert(`Chyba pri evidencii platby: ${error.message}`);
    } finally {
      submitButton.disabled = false;
      cancelButton.disabled = false;
      submitButton.textContent = "Zaevidovať platbu";
    }
  });

  window.openAdvancePaymentDialog = (documentId, remainingAmount, checkbox, onSuccess) => {
    const remaining = Number(remainingAmount);
    if (!Number.isFinite(remaining) || remaining <= 0) {
      if (checkbox) checkbox.checked = true;
      alert("Na tejto zálohovej faktúre nezostáva suma na úhradu.");
      return;
    }

    activeCheckbox = checkbox || null;
    if (activeCheckbox) activeCheckbox.checked = false;
    successCallback = onSuccess || null;
    delete form.dataset.requestId;
    document.getElementById("advancePaymentDocumentId").value = documentId;
    amountInput.max = remaining.toFixed(2);
    amountInput.value = remaining.toFixed(2);
    document.getElementById("advancePaymentRemaining").textContent = `${remaining.toFixed(2)} €`;
    const today = new Date();
    dateInput.value = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    dialog.showModal();
  };
})();
