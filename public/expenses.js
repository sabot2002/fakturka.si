let expenses = [];
let expenseAttachments = [];
let activeExpenseCompanyId = "";
let activeExpenseDetail = null;
let activeExpensePreviewRequest = 0;
let pendingExpenseState = "";
let manualExpenseEditingId = "";
let manualExpenseDraftId = "";
let manualExpenseDraftKey = "";
let manualExpenseDraftCompanyId = "";
let manualExpenseLocalId = "";
let manualExpenseRemoteId = "";
let manualExpenseSavedFileName = "";
let manualExpenseSkipDraftSave = false;
let manualExpenseSuppliers = [];
let manualSupplierSelectedId = "";
let activeExpenseApiEnabled = false;
let manualExpenseSubmissionUncertain = false;
let manualContactTargetExpense = false;

document.addEventListener("DOMContentLoaded", async () => {
  try {
    await window.globalCompanyReady;
    const companySelector = document.getElementById("globalCompanySelect");
    if (!companySelector) throw new Error("Výber firmy nie je dostupný.");
    activeExpenseCompanyId = companySelector.value;
    window.addEventListener("global-company-change", (event) => {
      if (document.getElementById("manualExpenseDialog").open
        && manualExpenseDraftCompanyId
        && String(event.detail?.companyId || "") !== manualExpenseDraftCompanyId) {
        document.getElementById("manualExpenseDialog").close();
      }
      activeExpenseCompanyId = String(event.detail?.companyId || "");
      void loadExpenses().catch((error) => showSyncStatus(error.message, true));
    });
    document.getElementById("syncButton").addEventListener("click", syncNow);
    document.getElementById("manualExpenseButton").addEventListener("click", () => openManualExpenseDialog());
    document.getElementById("createExpenseContactButton").addEventListener("click", () => openManualContactDialog(false));
    document.getElementById("createManualContactButton").addEventListener("click", () => openManualContactDialog(true));
    document.getElementById("closeManualContactDialog").addEventListener("click", closeManualContactDialog);
    document.getElementById("cancelManualContact").addEventListener("click", closeManualContactDialog);
    document.getElementById("lookupManualContactIco").addEventListener("click", () => {
      void lookupManualContactByIco();
    });
    document.getElementById("manualContactForm").addEventListener("submit", saveManualContact);
    document.getElementById("manualExpenseSaveLocal").addEventListener("click", saveManualExpenseLocally);
    document.getElementById("closeManualExpenseDialog").addEventListener("click", () => {
      document.getElementById("manualExpenseDialog").close();
    });
    document.getElementById("manualExpenseForm").addEventListener("submit", saveManualExpense);
    document.getElementById("manualExpenseDialog").addEventListener("close", () => {
      if (manualExpenseSkipDraftSave) {
        manualExpenseSkipDraftSave = false;
        return;
      }
      persistManualExpenseDraft();
    });
    document.getElementById("manualExpenseForm").addEventListener("input", handleManualExpenseFormChange);
    document.getElementById("manualExpenseForm").addEventListener("change", handleManualExpenseFormChange);
    document.getElementById("addManualExpenseItem").addEventListener("click", () => {
      addManualExpenseItemRow();
      persistManualExpenseDraft();
    });
    document.getElementById("manualExpenseState").addEventListener("change", updateManualPaidDate);
    document.getElementById("openManualSupplierPicker").addEventListener("click", openManualSupplierPicker);
    document.getElementById("closeManualSupplierPicker").addEventListener("click", () => {
      document.getElementById("manualSupplierPickerDialog").close();
    });
    document.getElementById("cancelManualSupplierPicker").addEventListener("click", () => {
      document.getElementById("manualSupplierPickerDialog").close();
    });
    document.getElementById("manualSupplierSearch").addEventListener("input", renderManualSupplierOptions);
    document.getElementById("manualSupplierPickerList").addEventListener("click", (event) => {
      const option = event.target.closest("[data-supplier-id]");
      if (!option) return;
      manualSupplierSelectedId = option.dataset.supplierId;
      renderManualSupplierOptions();
      document.getElementById("useManualSupplier").disabled = false;
    });
    document.getElementById("useManualSupplier").addEventListener("click", selectManualSupplier);
    document.getElementById("searchExpenses").addEventListener("input", renderExpenses);
    document.querySelectorAll(".expense-tab").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(".expense-tab").forEach((tab) => {
          const selected = tab === button;
          tab.classList.toggle("active", selected);
          tab.setAttribute("aria-selected", String(selected));
        });
        renderExpenses();
      });
    });
    document.getElementById("unlinkedTableBody").addEventListener("click", linkAttachment);
    document.getElementById("expensesTableBody").addEventListener("click", openExpenseDetail);
    document.getElementById("closeExpenseDialog").addEventListener("click", closeExpenseDialog);
    document.getElementById("expenseDetailsTab").addEventListener("click", () => setExpenseDialogView("details"));
    document.getElementById("expenseDocumentsTab").addEventListener("click", () => setExpenseDialogView("documents"));
    document.getElementById("editExpenseButton").addEventListener("click", editExpense);
    document.getElementById("cancelExpenseEdit").addEventListener("click", cancelExpenseEdit);
    document.getElementById("expenseEditForm").addEventListener("submit", saveExpenseEdit);
    document.getElementById("expenseStateToggle").addEventListener("click", () => {
      setExpenseStateMenu(document.getElementById("expenseStateMenu").hidden);
    });
    document.getElementById("expenseStateOptions").addEventListener("click", (event) => {
      const option = event.target.closest("[data-expense-state]");
      if (option) setPendingExpenseState(option.dataset.expenseState);
    });
    document.getElementById("cancelExpenseStateButton").addEventListener("click", () => setExpenseStateMenu(false));
    document.getElementById("saveExpenseStateButton").addEventListener("click", () => {
      void changeExpensePaymentState(pendingExpenseState);
    });
    document.getElementById("expensePaidAtInput").addEventListener("input", updateExpenseStateActions);
    document.getElementById("uploadExpenseDocumentButton").addEventListener("click", () => {
      document.getElementById("uploadExpenseDocumentInput").click();
    });
    document.getElementById("uploadExpenseDocumentInput").addEventListener("change", uploadExpenseAttachment);
    document.getElementById("exportExpenseDocumentsButton").addEventListener("click", exportExpenseAttachments);
    document.getElementById("printExpenseAttachmentButton").addEventListener("click", printExpenseAttachment);
    document.getElementById("saveExpenseLocalNote").addEventListener("click", saveExpenseLocalNote);
    const restored = await restoreManualExpenseDraftFromQuery(companySelector);
    if (!restored) await loadExpenses();
  } catch (error) {
    showSyncStatus(error.message, true);
  }
});

function showSyncStatus(message, isError = false) {
  const status = document.getElementById("syncStatus");
  status.textContent = message || "";
  status.classList.toggle("error", isError);
}

function setExpenseDialogView(view) {
  const dialog = document.getElementById("expenseDialog");
  const detailsSelected = view !== "documents";
  dialog.dataset.expenseView = detailsSelected ? "details" : "documents";
  document.getElementById("expenseDetailsTab").setAttribute("aria-selected", String(detailsSelected));
  document.getElementById("expenseDocumentsTab").setAttribute("aria-selected", String(!detailsSelected));
}

function formatDate(value) {
  if (value == null || value === "") return "—";
  const date = new Date(typeof value === "number" ? value : value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("sk-SK").format(date);
}

function formatMoney(value, currency = "EUR") {
  if (value == null || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat("sk-SK", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function appendTextCell(row, value, className = "") {
  const cell = document.createElement("td");
  if (className) cell.className = className;
  cell.textContent = value == null || value === "" ? "—" : String(value);
  row.appendChild(cell);
  return cell;
}

function attachmentContentUrl(attachment, download = false) {
  const url = `/api/expenses/attachments/${encodeURIComponent(attachment.id)}/content`;
  return download ? `${url}?download=1` : url;
}

function createAttachmentLink(attachment) {
  const link = document.createElement("a");
  link.className = "file-link";
  link.href = attachmentContentUrl(attachment);
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = attachment.filename;
  return link;
}

function expenseName(expense) {
  return expense.name || "—";
}

function expenseSubject(expense) {
  return expenseSupplierSummary(expense);
}

function expenseSupplier(expense) {
  return expense.manualSupplier
    || expense.localSupplierOverride
    || (expense.supplier && typeof expense.supplier === "object" ? expense.supplier : null)
    || {};
}

function expenseSupplierSummary(expense) {
  const supplier = expenseSupplier(expense);
  const summary = [
    supplier.name || "",
    expenseSupplierIdentifiers(expense),
  ].filter(Boolean).join(" · ");
  return summary || (expense.localOnly ? "" : "Dodávateľ nie je uvedený v údajoch z API");
}

function expenseSupplierIdentifiers(expense) {
  const supplier = expenseSupplier(expense);
  return [
    supplier.ico ? `IČO ${supplier.ico}` : "",
    supplier.dic ? `DIČ ${supplier.dic}` : "",
  ].filter(Boolean).join(" · ");
}

function expenseInvoiceNumber(expense) {
  return expense.supplierInvoiceNumber
    || expense.originalInvoiceNumber
    || expense.expenseNumber
    || "—";
}

function expenseSourceLabel(source) {
  const normalized = String(source || "").toUpperCase();
  if (normalized === "PEPPOL") return "Peppol";
  if (normalized === "EMAIL") return "E-mail";
  if (normalized === "MANUAL") return "Manuálne";
  return source || "Neznámy";
}

function expenseStateLabel(state) {
  const labels = {
    NOT_PAID: "Nezaplatené",
    PARTIALLY_PAID: "Čiastočne zaplatené",
    PAID: "Zaplatené",
  };
  return labels[state] || state || "—";
}

function expenseTypeLabel(type) {
  const labels = {
    RECEIVED_INVOICE: "Prijatá faktúra",
    CASH_RECEIPT: "Bloček",
    PROFORMA: "Proforma",
    CREDIT_NOTE: "Dobropis",
    OTHER: "Iný doklad",
  };
  return labels[type] || type || "";
}

function expensePaymentMethodLabel(method) {
  const labels = {
    BANK_TRANSFER: "Bankový prevod",
    CASH: "Hotovosť",
    CARD: "Platobná karta",
    ONLINE_PAYMENT: "Online platba",
    CASH_ON_DELIVERY: "Dobierka",
    CREDIT: "Kredit",
    DIRECT_DEBIT: "Inkaso",
    QR_PAYMENT: "QR platba",
    CHECK: "Šek",
    OTHER: "Iný spôsob",
  };
  return labels[method] || method || "";
}

function renderExpenses() {
  const body = document.getElementById("expensesTableBody");
  body.replaceChildren();
  const query = document.getElementById("searchExpenses").value.trim().toLowerCase();
  const filtered = expenses.filter((expense) => {
    if (!query) return true;
    return [
      expenseName(expense),
      expenseSubject(expense),
      expense.name,
      expenseInvoiceNumber(expense),
      expense.description,
      expense.expenseNumber,
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  if (filtered.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 9;
    cell.className = "empty";
    cell.textContent = expenses.length ? "Pre zadané filtre sa nenašli žiadne náklady." : "Zatiaľ nie sú synchronizované žiadne náklady.";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  for (const expense of filtered) {
    const row = document.createElement("tr");
    const dateCell = appendTextCell(row, "", "expense-date-cell");
    if (expense.localOnly) {
      const warning = document.createElement("span");
      warning.className = "local-expense-warning";
      warning.textContent = "⚠";
      warning.title = "Faktúra je uložená iba lokálne";
      warning.setAttribute("role", "img");
      warning.setAttribute("aria-label", "Uložené lokálne – ešte neodoslané do Fakturuj.si");
      dateCell.append(warning, document.createTextNode(formatDate(expense.issueDate)));
    } else {
      dateCell.textContent = formatDate(expense.issueDate);
    }
    const supplier = expenseSupplier(expense);
    const nameCell = document.createElement("td");
    nameCell.className = "expense-name-cell";
    row.appendChild(nameCell);
    const supplierName = document.createElement("span");
    supplierName.className = "expense-supplier-name";
    supplierName.textContent = supplier.name
      || (expense.localOnly ? "Dodávateľ neuvedený" : "Dodávateľ nie je uvedený v údajoch z API");
    nameCell.appendChild(supplierName);
    const supplierIdentifiers = expenseSupplierIdentifiers(expense);
    if (supplierIdentifiers) {
      const identifiers = document.createElement("span");
      identifiers.className = "muted expense-supplier-identifiers";
      identifiers.textContent = supplierIdentifiers;
      nameCell.appendChild(identifiers);
    }
    const costName = document.createElement("span");
    costName.className = "expense-name-label";
    costName.textContent = expenseName(expense);
    nameCell.appendChild(costName);
    appendTextCell(row, expenseInvoiceNumber(expense), "number");
    const amountCell = document.createElement("td");
    amountCell.className = "amount";
    amountCell.textContent = formatMoney(expense.price, expense.currency || "EUR");
    if (Number.isFinite(Number(expense.vatAmount))) {
      const vat = document.createElement("span");
      vat.className = "muted";
      vat.textContent = ` · DPH ${formatMoney(expense.vatAmount, expense.currency || "EUR")}`;
      amountCell.appendChild(vat);
    }
    row.appendChild(amountCell);
    appendTextCell(row, formatDate(expense.dueDate), "expense-date-cell");
    const stateCell = document.createElement("td");
    stateCell.appendChild(makeBadge(expense.localOnly ? "Uložené lokálne" : expenseStateLabel(expense.state)));
    if (expense.remoteDeletedAt) {
      stateCell.appendChild(document.createTextNode(" "));
      stateCell.appendChild(makeBadge("Odstránené z Fakturuj.si"));
    }
    if (expense.approvalStatus) {
      stateCell.appendChild(document.createTextNode(" "));
      stateCell.appendChild(makeBadge(`Schválenie: ${expense.approvalStatus}`));
    }
    row.appendChild(stateCell);
    const sourceCell = document.createElement("td");
    sourceCell.appendChild(makeBadge(expenseSourceLabel(expense.source)));
    row.appendChild(sourceCell);
    const documentsCell = document.createElement("td");
    const expenseFiles = expenseAttachments.filter((attachment) => attachment.remoteId === expense.remoteId);
    if (expenseFiles.length === 0) {
      documentsCell.textContent = expense.file != null
        ? "Súbor vo Fakturuj.si (API stiahnutie nie je zdokumentované)"
        : expense.source === "PEPPOL"
          ? "Peppol súbory sa nepodarilo archivovať"
          : "—";
    } else {
      expenseFiles.forEach((attachment) => documentsCell.appendChild(createAttachmentLink(attachment)));
    }
    row.appendChild(documentsCell);
    const actionsCell = document.createElement("td");
    const detailButton = document.createElement("button");
    detailButton.type = "button";
    detailButton.className = "button button-secondary";
    detailButton.dataset.expenseDetails = expense.remoteId;
    detailButton.textContent = "Otvoriť";
    actionsCell.appendChild(detailButton);
    row.appendChild(actionsCell);
    body.appendChild(row);
  }
}

function makeBadge(label) {
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = label;
  return badge;
}

function renderUnlinkedAttachments() {
  const body = document.getElementById("unlinkedTableBody");
  body.replaceChildren();
  const unlinked = expenseAttachments.filter((attachment) =>
    attachment.sourceType === "EMAIL" && !attachment.remoteId,
  );
  document.getElementById("attachmentCount").textContent = String(unlinked.length);

  if (unlinked.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 5;
    cell.className = "empty";
    cell.textContent = "Žiadne nepriradené emailové prílohy.";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  for (const attachment of unlinked) {
    const row = document.createElement("tr");
    row.dataset.attachmentId = attachment.id;
    appendTextCell(row, formatDate(attachment.receivedAt));
    const fileCell = document.createElement("td");
    fileCell.appendChild(createAttachmentLink(attachment));
    row.appendChild(fileCell);
    appendTextCell(row, [attachment.subject, attachment.from].filter(Boolean).join(" · "));
    appendTextCell(row, `${(attachment.byteLength / 1024).toFixed(0)} KB`);
    const actionCell = document.createElement("td");
    const controls = document.createElement("div");
    controls.className = "link-control";
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Náklad pre prílohu ${attachment.filename}`);
    select.appendChild(new Option("Vyberte náklad", ""));
    expenses.forEach((expense) => {
      const label = `${expenseName(expense)} · ${expenseSubject(expense)} · ${expenseInvoiceNumber(expense)} · ${formatMoney(expense.price, expense.currency || "EUR")}`;
      select.appendChild(new Option(label, expense.remoteId));
    });
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary";
    button.dataset.linkAttachment = attachment.id;
    button.textContent = "Priradiť";
    controls.append(select, button);
    actionCell.appendChild(controls);
    row.appendChild(actionCell);
    body.appendChild(row);
  }
}

function setExpenseDialogStatus(message, isError = false) {
  const status = document.getElementById("expenseDialogStatus");
  status.textContent = message || "";
  status.classList.toggle("error", isError);
}

function addExpenseDetailField(list, label, value, fullWidth = false) {
  const item = document.createElement("div");
  item.className = `expense-detail-field${fullWidth ? " full-width" : ""}`;
  const term = document.createElement("dt");
  term.textContent = label;
  const description = document.createElement("dd");
  description.textContent = String(value);
  item.append(term, description);
  list.appendChild(item);
}

function addExpenseDetailSection(container, title, values, gridClass = "") {
  const visibleValues = values.filter(([, value]) =>
    value !== undefined && value !== null && value !== "" && value !== "—",
  );
  if (visibleValues.length === 0) return;
  const section = document.createElement("section");
  section.className = "expense-detail-section";
  const heading = document.createElement("h4");
  heading.textContent = title;
  const fields = document.createElement("dl");
  fields.className = `expense-detail-grid${gridClass ? ` ${gridClass}` : ""}`;
  visibleValues.forEach(([label, value]) => addExpenseDetailField(fields, label, value));
  section.append(heading, fields);
  container.appendChild(section);
}

function displayRelation(value) {
  if (!value || typeof value !== "object") {
    if (typeof value === "string" && /^[a-f0-9]{24}$/i.test(value)) return "Údaj nie je uvedený.";
    return value || "—";
  }
  return value.title || value.companyName || value.name || value.code || "—";
}

function addExpenseItemsSection(container, items, currency) {
  const section = document.createElement("section");
  section.className = "expense-detail-section expense-items-section";
  const heading = document.createElement("h4");
  heading.textContent = "Položky";
  section.appendChild(heading);

  const validItems = Array.isArray(items)
    ? items.filter((item) => item && typeof item === "object" && !Array.isArray(item))
    : [];
  if (validItems.length === 0) {
    const empty = document.createElement("p");
    empty.className = "expense-items-empty";
    empty.textContent = "Rozpis položiek nie je dostupný v údajoch vrátených cez API Fakturuj.si.";
    section.appendChild(empty);
    container.appendChild(section);
    return;
  }

  const wrapper = document.createElement("div");
  wrapper.className = "expense-items-table-wrap";
  const table = document.createElement("table");
  table.className = "expense-items-table";
  const headers = ["Položka", "Množstvo", "Cena za jednotku bez DPH", "DPH", "Základ bez DPH"];
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  headers.forEach((label) => {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    headerRow.appendChild(cell);
  });
  head.appendChild(headerRow);
  table.appendChild(head);

  const body = document.createElement("tbody");
  validItems.forEach((item) => {
    const row = document.createElement("tr");
    const quantity = Number(item.quantity);
    const price = Number(item.price);
    const vatRate = Number(item.vatRate);
    const hasQuantity = item.quantity != null && item.quantity !== ""
      && Number.isFinite(quantity) && quantity > 0;
    const hasPrice = item.price != null && item.price !== "" && Number.isFinite(price);
    const hasVatRate = item.vatRate != null && item.vatRate !== ""
      && Number.isFinite(vatRate);
    const quantityLabel = hasQuantity
      ? `${new Intl.NumberFormat("sk-SK", { maximumFractionDigits: 4 }).format(quantity)}${item.unit ? ` ${item.unit}` : ""}`
      : "—";
    const lineBase = hasQuantity && hasPrice ? quantity * price : null;

    appendTextCell(row, item.name || "Položka");
    appendTextCell(row, quantityLabel);
    appendTextCell(row, hasPrice ? formatMoney(price, currency) : "—", "numeric");
    appendTextCell(row, hasVatRate
      ? `${new Intl.NumberFormat("sk-SK", { maximumFractionDigits: 2 }).format(vatRate)} %`
      : "—", "numeric");
    appendTextCell(row, lineBase == null ? "—" : formatMoney(lineBase, currency), "numeric");
    body.appendChild(row);
  });
  table.appendChild(body);
  wrapper.appendChild(table);
  section.appendChild(wrapper);
  container.appendChild(section);
}

function renderExpensePaymentState(expense) {
  const toggle = document.getElementById("expenseStateToggle");
  const state = expense.state || "NOT_PAID";
  const immutable = expenseMutationLockReason(expense);
  const manualPaid = isManuallyEnteredExpense(expense)
    && String(state).toUpperCase() === "PAID";
  document.getElementById("expenseStateLabel").textContent = expenseStateLabel(state);
  toggle.classList.remove("is-paid", "is-partial", "is-unpaid");
  toggle.classList.add(state === "PAID" ? "is-paid" : state === "PARTIALLY_PAID" ? "is-partial" : "is-unpaid");

  const deleted = Boolean(expense.remoteDeletedAt);
  document.getElementById("expensePaidAtInput").value = dateInputValue(expense.paidAt) || todayInputDate();
  toggle.disabled = deleted || Boolean(immutable);
  document.getElementById("expenseLocalNote").disabled = manualPaid;
  document.getElementById("saveExpenseLocalNote").disabled = manualPaid;
  document.getElementById("expenseStateMenu").hidden = true;
  toggle.setAttribute("aria-expanded", "false");
  pendingExpenseState = state;
  setPendingExpenseState(state);
  document.getElementById("editExpenseButton").hidden = deleted || Boolean(immutable);
}

function expenseMutationLockReason(expense) {
  const source = String(expense?.source || "").toUpperCase();
  const state = String(expense?.state || "").toUpperCase();
  if (source === "PEPPOL") {
    return "Faktúra prijatá cez Peppol je nemenná. Upraviť možno iba internú poznámku.";
  }
  if (isManuallyEnteredExpense(expense) && state === "PAID") {
    return "Zaplatenú manuálne zadanú faktúru už nemožno meniť.";
  }
  return "";
}

function isManuallyEnteredExpense(expense) {
  return String(expense?.source || "").toUpperCase() === "MANUAL"
    || expense?.localManualMetadata != null
    || expense?.rawData?.localManualMetadata != null;
}

function setPendingExpenseState(state) {
  pendingExpenseState = state;
  document.querySelectorAll("[data-expense-state]").forEach((option) => {
    option.setAttribute("aria-pressed", String(option.dataset.expenseState === state));
  });
  const locked = Boolean(expenseMutationLockReason(activeExpenseDetail));
  const deleted = Boolean(activeExpenseDetail?.remoteDeletedAt);
  document.getElementById("expensePaidAtInput").disabled = deleted || locked;
  updateExpenseStateActions();
}

function updateExpenseStateActions() {
  const saveButton = document.getElementById("saveExpenseStateButton");
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt
    || expenseMutationLockReason(activeExpenseDetail)) {
    saveButton.disabled = true;
    return;
  }
  const stateChanged = pendingExpenseState !== (activeExpenseDetail.state || "NOT_PAID");
  const selectedPaidAt = dateInputEpoch(document.getElementById("expensePaidAtInput").value);
  const currentPaidAt = dateInputEpoch(dateInputValue(activeExpenseDetail.paidAt));
  const paidDateChanged = pendingExpenseState === "PAID" && selectedPaidAt !== currentPaidAt;
  saveButton.disabled = !stateChanged && !paidDateChanged;
}

function setExpenseStateMenu(open) {
  const menu = document.getElementById("expenseStateMenu");
  const toggle = document.getElementById("expenseStateToggle");
  if (open && (!activeExpenseDetail || expenseMutationLockReason(activeExpenseDetail))) return;
  menu.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  if (open) {
    setPendingExpenseState(activeExpenseDetail?.state || "NOT_PAID");
    return;
  }
  if (activeExpenseDetail) {
    document.getElementById("expensePaidAtInput").value =
      dateInputValue(activeExpenseDetail.paidAt) || todayInputDate();
    setPendingExpenseState(activeExpenseDetail.state || "NOT_PAID");
  }
}

function localExpenseAttachments(expense) {
  const remoteId = expense.remoteId || expense._id || expense.id;
  return expenseAttachments.filter((attachment) => attachment.remoteId === remoteId);
}

function renderExpenseDocumentPane(expense, attachments) {
  const preview = document.getElementById("expenseDocumentPreview");
  const list = document.getElementById("expenseDocumentList");
  const switcher = document.getElementById("expenseDocumentSwitcher");
  const downloadXmlButton = document.getElementById("downloadExpenseXmlButton");
  const exportButton = document.getElementById("exportExpenseDocumentsButton");
  const printButton = document.getElementById("printExpenseAttachmentButton");
  const remoteId = expense.remoteId || expense._id || expense.id;
  const xmlAttachment = attachments.find((attachment) => attachment.sourceType === "PEPPOL_XML");
  const pdfAttachment = attachments.find((attachment) => attachment.contentType === "application/pdf");
  const imageAttachment = attachments.find((attachment) => (
    String(attachment.contentType || "").startsWith("image/")
  ));
  preview.replaceChildren();
  list.replaceChildren();
  switcher.replaceChildren();
  exportButton.disabled = attachments.length === 0;
  exportButton.dataset.remoteId = remoteId;
  const printableAttachment = pdfAttachment || imageAttachment;
  printButton.disabled = !printableAttachment;
  printButton.dataset.attachmentId = printableAttachment?.id || "";
  printButton.title = printableAttachment
    ? `Vytlačiť ${printableAttachment.filename}`
    : "Tlač je dostupná po archivovaní PDF alebo obrázka.";
  downloadXmlButton.hidden = !xmlAttachment;
  downloadXmlButton.href = xmlAttachment ? attachmentContentUrl(xmlAttachment, true) : "";
  downloadXmlButton.setAttribute("aria-label", "Stiahnuť originálne Peppol XML");

  if (attachments.length === 0) {
    const empty = document.createElement("p");
    empty.className = "expense-document-empty";
    empty.textContent = expense.file != null
      ? "Fakturuj.si eviduje súbor, ale cez API ho nemožno stiahnuť. Stiahnite ho vo Fakturuj.si a nahrajte do lokálneho archívu."
      : "K tomuto nákladu zatiaľ nemáme lokálne archivovaný dokument.";
    preview.appendChild(empty);
  } else {
    const modes = [];
    if (xmlAttachment) modes.push({ id: "xml", label: "Faktúra z XML" });
    if (pdfAttachment) modes.push({ id: "pdf", label: "PDF" });
    if (imageAttachment) modes.push({ id: "image", label: "Obrázok" });
    if (modes.length === 0) modes.push({ id: "files", label: "Prílohy" });

    const selectedMode = xmlAttachment ? "xml" : pdfAttachment ? "pdf" : imageAttachment ? "image" : "files";
    modes.forEach((mode) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button-secondary";
      button.textContent = mode.label;
      button.setAttribute("aria-pressed", String(mode.id === selectedMode));
      button.addEventListener("click", () => {
        switcher.querySelectorAll("button").forEach((item) => {
          item.setAttribute("aria-pressed", String(item === button));
        });
        void showExpenseDocumentPreview(mode.id, {
          expense,
          xmlAttachment,
          pdfAttachment,
          imageAttachment,
        });
      });
      switcher.appendChild(button);
    });
    void showExpenseDocumentPreview(selectedMode, {
      expense,
      xmlAttachment,
      pdfAttachment,
      imageAttachment,
    });
  }

  attachments.forEach((attachment) => {
    const item = document.createElement("div");
    item.className = "expense-document-item";
    const fileLink = document.createElement("a");
    fileLink.href = attachmentContentUrl(attachment);
    fileLink.target = "_blank";
    fileLink.rel = "noopener";
    fileLink.textContent = attachment.filename;
    const downloadLink = document.createElement("a");
    downloadLink.href = attachmentContentUrl(attachment, true);
    downloadLink.textContent = "Stiahnuť";
    downloadLink.setAttribute("aria-label", `Stiahnuť ${attachment.filename}`);
    item.append(fileLink, downloadLink);
    list.appendChild(item);
  });
}

function showExpenseDocumentPreview(mode, { expense, xmlAttachment, pdfAttachment, imageAttachment }) {
  const preview = document.getElementById("expenseDocumentPreview");
  const remoteId = expense.remoteId || expense._id || expense.id;
  const requestId = ++activeExpensePreviewRequest;
  preview.replaceChildren();

  if (mode === "pdf" && pdfAttachment) {
    const frame = document.createElement("iframe");
    frame.src = attachmentContentUrl(pdfAttachment);
    frame.title = `Náhľad PDF ${pdfAttachment.filename}`;
    frame.loading = "lazy";
    preview.appendChild(frame);
    return;
  }
  if (mode === "image" && imageAttachment) {
    const image = document.createElement("img");
    image.src = attachmentContentUrl(imageAttachment);
    image.alt = `Náhľad ${imageAttachment.filename}`;
    preview.appendChild(image);
    return;
  }
  if (mode === "xml" && xmlAttachment) {
    const loading = document.createElement("p");
    loading.className = "expense-document-empty";
    loading.textContent = "Načítavam náhľad faktúry z XML…";
    preview.appendChild(loading);
    const companyId = activeExpenseCompanyId;
    fetch(`/api/expenses/${encodeURIComponent(remoteId)}/peppol/preview?companyId=${encodeURIComponent(companyId)}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Náhľad z XML sa nepodarilo vytvoriť.");
        if (requestId !== activeExpensePreviewRequest) return;
        preview.replaceChildren(createUblInvoicePreview(result.preview));
      })
      .catch((error) => {
        if (requestId !== activeExpensePreviewRequest) return;
        console.error("Náhľad prijatej e-faktúry z XML zlyhal.", error);
        const message = document.createElement("p");
        message.className = "expense-document-empty";
        message.textContent = error.message;
        preview.replaceChildren(message);
      });
    return;
  }

  const note = document.createElement("p");
  note.className = "expense-document-empty";
  note.textContent = "Originálne XML alebo ZIP je dostupné v zozname súborov na stiahnutie.";
  preview.appendChild(note);
}

function createUblInvoicePreview(data) {
  const article = document.createElement("article");
  article.className = "expense-ubl-document";
  const title = document.createElement("h5");
  title.textContent = `${data.type === "CreditNote" ? "Dobropis" : "Faktúra"} ${data.number || ""}`.trim();
  article.appendChild(title);

  const metadata = document.createElement("p");
  metadata.textContent = [
    data.issueDate ? `Dátum vystavenia: ${formatDate(data.issueDate)}` : "",
    data.dueDate ? `Splatnosť: ${formatDate(data.dueDate)}` : "",
    data.currency ? `Mena: ${data.currency}` : "",
  ].filter(Boolean).join(" · ");
  article.appendChild(metadata);

  const parties = document.createElement("div");
  parties.className = "expense-ubl-parties";
  appendUblPartyCard(parties, "Dodávateľ", data.supplier);
  appendUblPartyCard(parties, "Odberateľ", data.customer);
  article.appendChild(parties);

  if (data.items?.length) {
    const wrapper = document.createElement("div");
    wrapper.className = "expense-items-table-wrap";
    const table = document.createElement("table");
    table.className = "expense-ubl-items";
    const head = document.createElement("thead");
    const header = document.createElement("tr");
    ["Položka", "Množstvo", "Jedn. cena", "DPH", "Spolu"].forEach((label) => {
      const cell = document.createElement("th");
      cell.textContent = label;
      header.appendChild(cell);
    });
    head.appendChild(header);
    table.appendChild(head);
    const body = document.createElement("tbody");
    data.items.forEach((line) => {
      const row = document.createElement("tr");
      const quantity = [line.quantity, line.unit].filter((value) => value != null && value !== "").join(" ");
      [
        line.name,
        quantity,
        line.unitPrice == null ? "—" : formatMoney(line.unitPrice, data.currency || "EUR"),
        line.vatPercent == null ? "—" : `${line.vatPercent} %`,
        line.total == null ? "—" : formatMoney(line.total, data.currency || "EUR"),
      ].forEach((value, index) => {
        const cell = document.createElement("td");
        cell.textContent = value == null || value === "" ? "—" : String(value);
        if (index > 0) cell.className = "numeric";
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
    table.appendChild(body);
    wrapper.appendChild(table);
    article.appendChild(wrapper);
  }

  const totals = document.createElement("div");
  totals.className = "expense-ubl-totals";
  appendUblTotal(totals, "Základ dane", data.totals?.taxExclusive, data.currency);
  appendUblTotal(totals, "DPH", data.totals?.tax, data.currency);
  appendUblTotal(totals, "Celkom", data.totals?.payable, data.currency);
  article.appendChild(totals);
  return article;
}

function appendUblPartyCard(container, label, party = {}) {
  const card = document.createElement("div");
  card.className = "expense-ubl-card";
  const heading = document.createElement("strong");
  heading.textContent = label;
  card.appendChild(heading);
  [
    party.name,
    party.registrationId ? `IČO: ${party.registrationId}` : "",
    party.taxId ? `IČ DPH: ${party.taxId}` : "",
    party.address,
  ].filter(Boolean).forEach((value) => {
    const line = document.createElement("div");
    line.textContent = value;
    card.appendChild(line);
  });
  container.appendChild(card);
}

function appendUblTotal(container, label, amount, currency) {
  if (amount == null) return;
  const card = document.createElement("div");
  card.className = "expense-ubl-card";
  const heading = document.createElement("strong");
  heading.textContent = label;
  const value = document.createElement("div");
  value.textContent = formatMoney(amount, currency || "EUR");
  card.append(heading, value);
  container.appendChild(card);
}

function renderExpenseDetail() {
  if (!activeExpenseDetail) return;
  const expense = activeExpenseDetail;
  const supplier = expenseSupplier(expense);
  const fields = document.getElementById("expenseDetailsList");
  fields.replaceChildren();
  addExpenseDetailSection(fields, "Doklad", [
    ["Názov nákladu", expense.name],
    ["Subjekt / odberateľ", displayRelation(expense.company)],
    ["Dodávateľ", supplier.name],
    ["IČO dodávateľa", supplier.ico],
    ["DIČ dodávateľa", supplier.dic],
    ["IČ DPH dodávateľa", supplier.icDph],
    ["Typ dokladu", expenseTypeLabel(expense.type)],
    ["Číslo nákladu", expense.expenseNumber],
    ["Číslo faktúry dodávateľa", expense.supplierInvoiceNumber],
    ["Variabilný symbol", expense.variableSymbol],
    ["IBAN dodávateľa", String(expense.source || "").toUpperCase() === "EMAIL"
      ? "Doklad prišiel e-mailom. IBAN overte u dodávateľa"
      : String(expense.source || "").toUpperCase() === "MANUAL"
        ? supplier.iban
        : expense.company?.iban],
    ["Zdroj dokladu", expenseSourceLabel(expense.source)],
  ]);
  addExpenseItemsSection(fields, expense.items, expense.currency || "EUR");
  addExpenseDetailSection(fields, "Suma a úhrada", [
    ["Suma", formatMoney(expense.price, expense.currency || "EUR")],
    ["DPH", expense.vatAmount == null ? "" : formatMoney(expense.vatAmount, expense.currency || "EUR")],
    ["Mena", expense.currency],
    ["Spôsob úhrady", expensePaymentMethodLabel(expense.paymentMethod)],
    ["Kategória", displayRelation(expense.category)],
    ["Nákladové stredisko", displayRelation(expense.costCenter)],
  ]);
  addExpenseDetailSection(fields, "Dátumy", [
    ["Dátum vystavenia", formatDate(expense.issueDate)],
    ["Dátum dodania", formatDate(expense.deliveryDate)],
    ["Dátum splatnosti", formatDate(expense.dueDate)],
    ["Dátum prijatia", formatDate(expense.receivedAt)],
  ], "expense-date-grid");
  addExpenseDetailSection(fields, "Subjekt na faktúre", [
    ["IČO", expense.company?.ico],
    ["DIČ", expense.company?.dic],
    ["IČ DPH", expense.company?.icDph],
    ["Adresa", expense.company?.address],
    ["Mesto", expense.company?.city],
    ["PSČ", expense.company?.postalCode],
    ["E-mail", expense.company?.email],
  ]);

  if (typeof expense.description === "string" && expense.description.trim()) {
    const note = document.createElement("details");
    note.className = "expense-detail-section expense-description";
    const summary = document.createElement("summary");
    summary.textContent = "Popis a poznámka k importu";
    const description = document.createElement("p");
    description.textContent = expense.description;
    note.append(summary, description);
    fields.appendChild(note);
  }

  const attachments = localExpenseAttachments(expense);
  document.getElementById("expenseLocalNote").value = expense.localNote || "";
  document.getElementById("expenseLocalNoteStatus").textContent = "";
  renderExpenseDocumentPane(expense, attachments);
  renderExpensePaymentState(expense);
}

async function openExpenseDetail(event) {
  const button = event.target.closest("[data-expense-details]");
  if (!button) return;
  const expense = expenses.find((item) => item.remoteId === button.dataset.expenseDetails);
  if (!expense) return;
  activeExpenseDetail = expense;
  document.getElementById("expenseEditForm").hidden = true;
  document.getElementById("expenseDetailsPanel").hidden = false;
  setExpenseDialogView("details");
  document.getElementById("expenseDialog").showModal();
  setExpenseDialogStatus("Načítavam detail nákladu…");
  try {
    const response = await fetch(
      `/api/expenses/${encodeURIComponent(expense.remoteId)}?companyId=${encodeURIComponent(activeExpenseCompanyId)}`,
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Detail nákladu sa nepodarilo načítať.");
    activeExpenseDetail = {
      ...result.expense,
      companyId: activeExpenseCompanyId,
      remoteId: expense.remoteId,
    };
    renderExpenseDetail();
    setExpenseDialogStatus(result.cached ? "Zobrazuje sa lokálna kópia odstráneného nákladu." : "");
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  }
}

function closeExpenseDialog() {
  document.getElementById("expenseDialog").close();
}

async function saveExpenseLocalNote() {
  if (!activeExpenseDetail) return;
  if (isManuallyEnteredExpense(activeExpenseDetail)
    && String(activeExpenseDetail.state || "").toUpperCase() === "PAID") {
    return setExpenseDialogStatus("Zaplatenú manuálne zadanú faktúru už nemožno meniť.", true);
  }
  const button = document.getElementById("saveExpenseLocalNote");
  const status = document.getElementById("expenseLocalNoteStatus");
  const note = document.getElementById("expenseLocalNote").value;
  button.disabled = true;
  status.classList.remove("error");
  status.textContent = "Ukladám…";
  try {
    const response = await fetch(
      `/api/expenses/${encodeURIComponent(activeExpenseDetail.remoteId)}`
        + "/local-note",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId: activeExpenseCompanyId, note }),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Poznámku sa nepodarilo uložiť.");
    activeExpenseDetail.localNote = result.localNote;
    const expense = expenses.find((item) => item.remoteId === activeExpenseDetail.remoteId);
    if (expense) expense.localNote = result.localNote;
    status.classList.remove("error");
    status.textContent = "Poznámka je uložená iba v tomto systéme.";
  } catch (error) {
    status.classList.add("error");
    status.textContent = error.message;
  } finally {
    button.disabled = isManuallyEnteredExpense(activeExpenseDetail)
      && String(activeExpenseDetail?.state || "").toUpperCase() === "PAID";
  }
}

async function uploadExpenseAttachment(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file || !activeExpenseDetail) return;
  const button = document.getElementById("uploadExpenseDocumentButton");
  button.disabled = true;
  setExpenseDialogStatus("Ukladám súbor do lokálneho archívu…");
  try {
    const formData = new FormData();
    formData.append("file", file);
    const response = await fetch(
      `/api/expenses/${encodeURIComponent(activeExpenseDetail.remoteId)}/attachments`
        + `?companyId=${encodeURIComponent(activeExpenseCompanyId)}`,
      { method: "POST", body: formData },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Súbor sa nepodarilo archivovať.");
    await loadExpenses();
    renderExpenseDetail();
    setExpenseDialogStatus(result.linkedExisting
      ? "Existujúca e-mailová príloha bola priradená k nákladu."
      : result.duplicate
        ? "Tento súbor už bol pri náklade archivovaný."
        : "Súbor bol uložený do lokálneho archívu.");
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  } finally {
    button.disabled = false;
    input.value = "";
  }
}

function exportExpenseAttachments() {
  if (!activeExpenseDetail || localExpenseAttachments(activeExpenseDetail).length === 0) return;
  const link = document.createElement("a");
  link.href = `/api/expenses/${encodeURIComponent(activeExpenseDetail.remoteId)}`
    + `/attachments.zip?companyId=${encodeURIComponent(activeExpenseCompanyId)}`;
  link.click();
}

function printExpenseAttachment() {
  const button = document.getElementById("printExpenseAttachmentButton");
  const attachment = localExpenseAttachments(activeExpenseDetail || {})
    .find((item) => item.id === button.dataset.attachmentId);
  if (!attachment) {
    setExpenseDialogStatus("Na tlač nie je archivované PDF ani obrázok.", true);
    return;
  }

  const printFrame = document.createElement("iframe");
  printFrame.className = "expense-print-frame";
  printFrame.title = `Tlač prílohy ${attachment.filename}`;
  printFrame.addEventListener("load", () => {
    try {
      printFrame.contentWindow.addEventListener("afterprint", () => printFrame.remove(), { once: true });
      printFrame.contentWindow.focus();
      printFrame.contentWindow.print();
    } catch (error) {
      printFrame.remove();
      setExpenseDialogStatus(`Prílohu sa nepodarilo vytlačiť: ${error.message}`, true);
    }
  });
  printFrame.src = attachmentContentUrl(attachment);
  document.body.appendChild(printFrame);
}

function dateInputValue(value) {
  if (value == null || value === "") return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function todayInputDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

function dateInputEpoch(value) {
  if (!value) return null;
  const parts = value.split("-").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
  const epoch = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  return Number.isFinite(epoch) ? epoch : null;
}

function updateManualPaidDate() {
  const paid = document.getElementById("manualExpenseState").value === "PAID";
  const paidAt = document.getElementById("manualExpensePaidAt");
  paidAt.required = paid;
  paidAt.disabled = !paid;
  if (!paid) paidAt.value = "";
}

function addManualExpenseItemRow(item = {}) {
  const row = document.createElement("div");
  row.className = "manual-expense-item-row";
  const fields = [
    ["name", "Názov položky", item.name || "", "text"],
    ["quantity", "Množstvo", item.quantity ?? "1", "number"],
    ["unit", "Jednotka", item.unit || "", "text"],
    ["price", "Cena za jednotku bez DPH", item.price ?? "", "number"],
    ["vatRate", "DPH %", item.vatRate ?? "0", "number"],
  ];
  fields.forEach(([name, label, value, type]) => {
    const wrapper = document.createElement("label");
    wrapper.textContent = label;
    const input = document.createElement("input");
    input.type = type;
    input.dataset.itemField = name;
    input.setAttribute("aria-label", label);
    if (type === "number") {
      input.min = name === "quantity" ? "0.0001" : "0";
      input.step = name === "quantity" || name === "vatRate" ? "0.0001" : "0.01";
    }
    input.value = String(value);
    wrapper.appendChild(input);
    row.appendChild(wrapper);
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "button button-secondary";
  remove.textContent = "Odstrániť";
  remove.setAttribute("aria-label", "Odstrániť položku faktúry");
  remove.addEventListener("click", () => {
    const container = document.getElementById("manualExpenseItems");
    if (container.children.length > 1) row.remove();
    else row.querySelectorAll("input").forEach((input) => {
      input.value = input.dataset.itemField === "quantity" ? "1" : input.dataset.itemField === "vatRate" ? "0" : "";
    });
    persistManualExpenseDraft();
  });
  row.appendChild(remove);
  document.getElementById("manualExpenseItems").appendChild(row);
}

function setManualExpenseField(id, value) {
  document.getElementById(id).value = value == null ? "" : String(value);
}

function newManualExpenseDraftId() {
  const bytes = new Uint8Array(12);
  window.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function manualExpenseDraftStorageKey(companyId, draftId) {
  return `draft_expense_${companyId}_${draftId}`;
}

function setManualExpenseStatus(message, isError = false) {
  const status = document.getElementById("manualExpenseStatus");
  status.textContent = message || "";
  status.classList.toggle("error", isError);
}

function updateManualExpenseSendAvailability() {
  const sendButton = document.getElementById("manualExpenseSave");
  const pickerButton = document.getElementById("openManualSupplierPicker");
  const localButton = document.getElementById("manualExpenseSaveLocal");
  const saving = document.getElementById("manualExpenseForm").dataset.saving === "true";
  sendButton.disabled = saving
    || ((manualExpenseLocalId || !manualExpenseEditingId) && !activeExpenseApiEnabled);
  sendButton.textContent = manualExpenseRemoteId
    ? "Dokončiť odoslanie"
    : manualExpenseSubmissionUncertain
      ? "Overiť odoslanie"
      : manualExpenseEditingId
        ? manualExpenseLocalId ? "Odoslať do Fakturuj.si" : "Uložiť zmeny"
        : "Odoslať do Fakturuj.si";
  sendButton.title = (manualExpenseLocalId || !manualExpenseEditingId) && !activeExpenseApiEnabled
    ? "Pre túto firmu nie je nakonfigurované API Fakturuj.si."
    : "";
  pickerButton.disabled = Boolean(manualExpenseRemoteId)
    || manualExpenseSubmissionUncertain;
  localButton.hidden = Boolean(manualExpenseEditingId && !manualExpenseLocalId);
  localButton.disabled = saving || Boolean(manualExpenseRemoteId) || manualExpenseSubmissionUncertain;
  localButton.textContent = manualExpenseLocalId ? "Uložiť lokálne zmeny" : "Uložiť lokálne";
}

function setManualExpenseSubmissionLocked(locked) {
  const form = document.getElementById("manualExpenseForm");
  for (const field of form.querySelectorAll("input, select, textarea, button")) {
    if (field.id === "manualExpenseFile" || field.id === "manualExpenseNote") continue;
    field.disabled = locked;
  }
  document.getElementById("openManualSupplierPicker").disabled = locked || !activeExpenseApiEnabled;
  updateManualPaidDate();
  if (locked) document.getElementById("manualExpensePaidAt").disabled = true;
  updateManualExpenseSendAvailability();
}

function isManualExpenseDraftMeaningful(payload) {
  return Boolean(
    payload.name.trim()
    || payload.supplierInvoiceNumber.trim()
    || payload.supplier.name.trim()
    || payload.price
    || payload.description.trim()
    || payload.localNote.trim()
    || payload.items.some((item) => item.name || item.price || item.unit),
  );
}

function persistManualExpenseDraft() {
  if (!manualExpenseDraftKey || manualExpenseEditingId) return;
  const payload = getManualExpensePayload();
  const file = document.getElementById("manualExpenseFile").files[0];
  const fileName = file?.name || manualExpenseSavedFileName;
  if (!manualExpenseRemoteId && !manualExpenseSubmissionUncertain && !isManualExpenseDraftMeaningful(payload)) {
    localStorage.removeItem(manualExpenseDraftKey);
    manualExpenseSavedFileName = "";
    window.renderGlobalDrafts?.();
    return;
  }
  const companySelector = document.getElementById("globalCompanySelect");
  const draft = {
    version: 1,
    draftId: manualExpenseDraftId,
    companyId: manualExpenseDraftCompanyId,
    companyName: companySelector?.selectedOptions?.[0]?.textContent?.trim() || "",
    payload,
    remoteId: manualExpenseRemoteId,
    submissionUncertain: manualExpenseSubmissionUncertain,
    fileName,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(manualExpenseDraftKey, JSON.stringify(draft));
    manualExpenseSavedFileName = fileName;
    window.renderGlobalDrafts?.();
  } catch (error) {
    console.error("Rozpracovanú faktúru sa nepodarilo uložiť.", error);
    setManualExpenseStatus(`Rozpracovanú faktúru sa nepodarilo uložiť: ${error.message}`, true);
  }
}

function handleManualExpenseFormChange(event) {
  if (event.target.id === "manualExpenseState") updateManualPaidDate();
  if (event.target.id.startsWith("manualSupplier") && event.target.id !== "manualExpenseSupplierContactId"
    && document.getElementById("manualExpenseSupplierContactId").value) {
    document.getElementById("manualExpenseSupplierContactId").value = "";
    setManualExpenseStatus("Údaje dodávateľa boli zmenené. Vyberte ho z kontaktov znova.");
  }
  if (event.target.id === "manualExpenseFile" && event.target.files[0]) {
    manualExpenseSavedFileName = event.target.files[0].name;
  }
  persistManualExpenseDraft();
}

async function restoreManualExpenseDraftFromQuery(companySelector) {
  const key = new URLSearchParams(window.location.search).get("expenseDraft");
  if (!key || !key.startsWith("draft_expense_")) return false;
  let draft;
  try {
    draft = JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    showSyncStatus(`Rozpracovanú faktúru sa nepodarilo načítať: ${error.message}`, true);
    return false;
  }
  if (!draft || typeof draft !== "object" || !draft.payload || !draft.draftId || !draft.companyId
    || manualExpenseDraftStorageKey(String(draft.companyId), draft.draftId) !== key) {
    showSyncStatus("Rozpracovaná faktúra nemá platný formát.", true);
    return false;
  }
  const companyOption = [...companySelector.options]
    .find((option) => String(option.value) === String(draft.companyId));
  if (!companyOption) {
    showSyncStatus("K firme z rozpracovanej faktúry nemáte prístup.", true);
    return false;
  }
  companySelector.value = String(draft.companyId);
  localStorage.setItem("activeCompanyId", String(draft.companyId));
  activeExpenseCompanyId = String(draft.companyId);
  try {
    await loadExpenses();
  } catch (error) {
    showSyncStatus(`Náklady sa nepodarilo načítať, ale rozpracovanú faktúru otvorím: ${error.message}`, true);
  }
  openManualExpenseDialog(null, { ...draft, key });
  return true;
}

function openManualExpenseDialog(expense = null, draft = null) {
  if (expense && expenseMutationLockReason(expense)) {
    return showSyncStatus(expenseMutationLockReason(expense), true);
  }
  if (!activeExpenseCompanyId) return showSyncStatus("Najprv vyberte firmu.", true);
  const form = document.getElementById("manualExpenseForm");
  form.reset();
  manualExpenseEditingId = expense?.remoteId || "";
  manualExpenseLocalId = expense?.localOnly ? expense.remoteId : "";
  manualExpenseDraftId = expense?.localOnly
    ? expense.remoteId
    : draft?.draftId || newManualExpenseDraftId();
  manualExpenseDraftCompanyId = String(draft?.companyId || activeExpenseCompanyId);
  manualExpenseDraftKey = manualExpenseEditingId
    ? ""
    : draft?.key || manualExpenseDraftStorageKey(manualExpenseDraftCompanyId, manualExpenseDraftId);
  manualExpenseRemoteId = draft?.remoteId || "";
  manualExpenseSubmissionUncertain = Boolean(draft?.submissionUncertain);
  manualExpenseSavedFileName = draft?.fileName || "";
  manualSupplierSelectedId = "";
  document.getElementById("manualExpenseName").maxLength = expense ? 512 : 200;
  document.getElementById("manualExpenseInvoiceNumber").maxLength = expense ? 128 : 64;
  document.getElementById("manualExpenseDescription").maxLength = expense ? 5000 : 1000;
  document.getElementById("manualExpenseTitle").textContent = manualExpenseLocalId
    ? "Odoslať lokálne uloženú faktúru"
    : expense ? "Upraviť manuálne zadanú faktúru" : manualExpenseRemoteId
      ? "Dokončiť odoslanie faktúry"
      : "Vložiť faktúru manuálne";
  document.getElementById("manualExpenseSave").textContent = expense
    ? manualExpenseLocalId ? "Odoslať do Fakturuj.si" : "Uložiť zmeny"
    : manualExpenseRemoteId ? "Dokončiť odoslanie" : "Odoslať do Fakturuj.si";
  setManualExpenseStatus("");

  const valuesSource = draft?.payload || expense || {};
  const supplier = valuesSource.supplier || valuesSource.manualSupplier
    || expense?.localSupplierOverride || {};
  const values = {
    manualExpenseName: valuesSource.name,
    manualSupplierName: supplier.name,
    manualSupplierIco: supplier.ico,
    manualSupplierDic: supplier.dic,
    manualSupplierIcDph: supplier.icDph,
    manualExpenseInvoiceNumber: valuesSource.supplierInvoiceNumber || valuesSource.originalInvoiceNumber,
    manualExpenseVariableSymbol: valuesSource.variableSymbol,
    manualSupplierIban: supplier.iban,
    manualSupplierAddress: supplier.address,
    manualSupplierCity: supplier.city,
    manualSupplierPostalCode: supplier.postalCode || supplier.zip,
    manualSupplierEmail: supplier.email,
    manualExpenseIssueDate: dateInputValue(valuesSource.issueDate),
    manualExpenseDeliveryDate: dateInputValue(valuesSource.deliveryDate),
    manualExpenseDueDate: dateInputValue(valuesSource.dueDate),
    manualExpenseReceivedAt: dateInputValue(valuesSource.receivedAt) || todayInputDate(),
    manualExpensePrice: valuesSource.price,
    manualExpenseVat: valuesSource.vatAmount,
    manualExpenseCurrency: valuesSource.currency || "EUR",
    manualExpenseCategory: typeof valuesSource.category === "string"
      ? valuesSource.category
      : displayRelation(valuesSource.category) === "—" ? "" : displayRelation(valuesSource.category),
    manualExpenseCostCenter: typeof valuesSource.costCenter === "string"
      ? valuesSource.costCenter
      : displayRelation(valuesSource.costCenter) === "—" ? "" : displayRelation(valuesSource.costCenter),
    manualExpensePaymentMethod: valuesSource.paymentMethod || "",
    manualExpenseState: valuesSource.state || "NOT_PAID",
    manualExpensePaidAt: dateInputValue(valuesSource.paidAt),
    manualExpenseDescription: valuesSource.description,
    manualExpenseNote: valuesSource.localNote,
  };
  Object.entries(values).forEach(([id, value]) => setManualExpenseField(id, value));
  setManualExpenseField("manualExpenseSupplierContactId", valuesSource.supplierContactId);
  document.getElementById("manualExpenseFile").value = "";
  const items = document.getElementById("manualExpenseItems");
  items.replaceChildren();
  const invoiceItems = Array.isArray(valuesSource.items) ? valuesSource.items : [];
  if (invoiceItems.length) invoiceItems.forEach((item) => addManualExpenseItemRow(item));
  else addManualExpenseItemRow();
  updateManualPaidDate();
  setManualExpenseSubmissionLocked(Boolean(manualExpenseRemoteId || manualExpenseSubmissionUncertain));
  updateManualExpenseSendAvailability();
  if (manualExpenseSavedFileName) {
    setManualExpenseStatus(`Koncept obnovený. Znovu vyberte súbor „${manualExpenseSavedFileName}“.`);
  } else if (manualExpenseSubmissionUncertain) {
    setManualExpenseStatus("Predchádzajúce odoslanie treba overiť vo Fakturuj.si. Ďalšie odoslanie je zablokované, aby nevznikla duplicita.", true);
  } else if (!expense && !activeExpenseApiEnabled) {
    setManualExpenseStatus("Pre túto firmu nie je nakonfigurované API Fakturuj.si.", true);
  }
  document.getElementById("manualExpenseDialog").showModal();
}

function getManualExpensePayload() {
  const items = [...document.getElementById("manualExpenseItems").children]
    .map((row) => Object.fromEntries(
      [...row.querySelectorAll("[data-item-field]")].map((field) => [field.dataset.itemField, field.value.trim()]),
    ))
    .filter((item) => item.name || item.price || item.unit);
  const value = (id) => document.getElementById(id).value.trim();
  return {
    companyId: manualExpenseDraftCompanyId || activeExpenseCompanyId,
    draftId: manualExpenseDraftId,
    supplierContactId: value("manualExpenseSupplierContactId"),
    name: value("manualExpenseName"),
    supplierInvoiceNumber: value("manualExpenseInvoiceNumber"),
    variableSymbol: value("manualExpenseVariableSymbol"),
    supplier: {
      name: value("manualSupplierName"),
      ico: value("manualSupplierIco"),
      dic: value("manualSupplierDic"),
      icDph: value("manualSupplierIcDph"),
      iban: value("manualSupplierIban"),
      address: value("manualSupplierAddress"),
      city: value("manualSupplierCity"),
      postalCode: value("manualSupplierPostalCode"),
      email: value("manualSupplierEmail"),
    },
    issueDate: value("manualExpenseIssueDate"),
    deliveryDate: value("manualExpenseDeliveryDate"),
    dueDate: value("manualExpenseDueDate"),
    receivedAt: value("manualExpenseReceivedAt"),
    price: value("manualExpensePrice"),
    vatAmount: value("manualExpenseVat"),
    currency: value("manualExpenseCurrency"),
    category: value("manualExpenseCategory"),
    costCenter: value("manualExpenseCostCenter"),
    paymentMethod: value("manualExpensePaymentMethod"),
    state: value("manualExpenseState"),
    paidAt: value("manualExpensePaidAt"),
    description: value("manualExpenseDescription"),
    localNote: document.getElementById("manualExpenseNote").value,
    items,
  };
}

function validateManualExpenseForm() {
  const form = document.getElementById("manualExpenseForm");
  for (const field of form.querySelectorAll("input, select, textarea")) {
    if (field.disabled || field.type === "hidden") continue;
    if (!field.checkValidity()) {
      field.reportValidity();
      return false;
    }
  }
  if ((!manualExpenseEditingId || manualExpenseLocalId)
    && !document.getElementById("manualExpenseSupplierContactId").value) {
    setManualExpenseStatus("Vyberte dodávateľa z kontaktov, aby sa správne priradil vo Fakturuj.si.", true);
    return false;
  }
  return true;
}

async function uploadManualExpenseFile(remoteId, file) {
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch(
    `/api/expenses/${encodeURIComponent(remoteId)}/attachments?companyId=${encodeURIComponent(manualExpenseDraftCompanyId)}`,
    { method: "POST", body: formData },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Prílohu sa nepodarilo archivovať.");
}

async function saveManualExpenseLocally() {
  if (!validateManualExpenseForm()) return;
  const form = document.getElementById("manualExpenseForm");
  if (form.dataset.saving === "true") return;
  const file = document.getElementById("manualExpenseFile").files[0];
  if (file && file.size > 25 * 1024 * 1024) {
    setManualExpenseStatus("Súbor prekračuje limit 25 MB.", true);
    return;
  }
  form.dataset.saving = "true";
  document.getElementById("manualExpenseSaveLocal").disabled = true;
  setManualExpenseStatus("Ukladám faktúru lokálne…");
  let localSaved = Boolean(manualExpenseLocalId);
  try {
    const payload = getManualExpensePayload();
    const localId = manualExpenseLocalId || manualExpenseEditingId;
    const response = await fetch(
      localId ? `/api/expenses/${encodeURIComponent(localId)}/manual` : "/api/expenses/manual",
      {
        method: localId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Faktúru sa nepodarilo uložiť lokálne.");
    localSaved = true;
    manualExpenseLocalId = result.expense.remoteId;
    manualExpenseEditingId = result.expense.remoteId;
    manualExpenseDraftId = result.expense.remoteId;
    if (file) await uploadManualExpenseFile(manualExpenseLocalId, file);
    await loadExpenses();
    if (manualExpenseDraftKey) localStorage.removeItem(manualExpenseDraftKey);
    window.renderGlobalDrafts?.();
    manualExpenseDraftKey = "";
    manualExpenseSkipDraftSave = true;
    document.getElementById("manualExpenseDialog").close();
    showSyncStatus("Uložené lokálne. Faktúru môžete neskôr otvoriť a odoslať do Fakturuj.si.");
  } catch (error) {
    setManualExpenseStatus(
      localSaved
        ? `Faktúra je uložená lokálne, ale prílohu alebo zoznam sa nepodarilo dokončiť: ${error.message}`
        : error.message,
      true,
    );
  } finally {
    form.dataset.saving = "false";
    updateManualExpenseSendAvailability();
  }
}

async function saveManualExpense(event) {
  event.preventDefault();
  if (!validateManualExpenseForm()) return;
  const form = document.getElementById("manualExpenseForm");
  const saveButton = document.getElementById("manualExpenseSave");
  if (form.dataset.saving === "true") return;
  const file = document.getElementById("manualExpenseFile").files[0];
  if (file && file.size > 25 * 1024 * 1024) {
    setManualExpenseStatus("Súbor prekračuje limit 25 MB.", true);
    return;
  }
  form.dataset.saving = "true";
  saveButton.disabled = true;
  setManualExpenseStatus(manualExpenseLocalId
    ? "Ukladám zmeny a odosielam faktúru do Fakturuj.si…"
    : manualExpenseEditingId ? "Ukladám zmeny…" : "Odosielam faktúru do Fakturuj.si…");
  try {
    const payload = getManualExpensePayload();
    const editingId = manualExpenseEditingId;
    if (editingId && !manualExpenseLocalId) {
      const response = await fetch(`/api/expenses/${encodeURIComponent(editingId)}/manual`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Faktúru sa nepodarilo uložiť.");
      if (file) await uploadManualExpenseFile(editingId, file);
      await loadExpenses();
      manualExpenseEditingId = "";
      manualExpenseSkipDraftSave = true;
      document.getElementById("manualExpenseDialog").close();
      showSyncStatus("Manuálna faktúra bola aktualizovaná.");
      return;
    }

    if (manualExpenseLocalId && !manualExpenseRemoteId && !manualExpenseSubmissionUncertain) {
      const localResponse = await fetch(`/api/expenses/${encodeURIComponent(manualExpenseLocalId)}/manual`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const localResult = await localResponse.json();
      if (!localResponse.ok) throw new Error(localResult.error || "Lokálnu faktúru sa nepodarilo aktualizovať.");
      if (file) await uploadManualExpenseFile(manualExpenseLocalId, file);
    }

    const formData = new FormData();
    formData.append("payload", JSON.stringify(payload));
    if (file) formData.append("file", file);
    manualExpenseSubmissionUncertain = true;
    setManualExpenseSubmissionLocked(true);
    persistManualExpenseDraft();
    const response = await fetch("/api/expenses/manual/send", {
      method: "POST",
      body: formData,
    });
    const result = await response.json();
    if (result.remoteId) {
      manualExpenseRemoteId = result.remoteId;
      manualExpenseSubmissionUncertain = false;
      setManualExpenseSubmissionLocked(true);
      persistManualExpenseDraft();
    } else if (result.outcomeUnknown) {
      manualExpenseSubmissionUncertain = true;
      setManualExpenseSubmissionLocked(true);
      persistManualExpenseDraft();
    } else {
      manualExpenseSubmissionUncertain = false;
      setManualExpenseSubmissionLocked(false);
      persistManualExpenseDraft();
    }
    if (!response.ok) throw new Error(result.error || "Faktúru sa nepodarilo odoslať.");
    await loadExpenses();
    if (manualExpenseDraftKey) localStorage.removeItem(manualExpenseDraftKey);
    window.renderGlobalDrafts?.();
    manualExpenseDraftKey = "";
    manualExpenseEditingId = "";
    manualExpenseLocalId = "";
    manualExpenseSkipDraftSave = true;
    document.getElementById("manualExpenseDialog").close();
    showSyncStatus("Faktúra bola odoslaná do Fakturuj.si a uložená v lokálnom archíve.");
  } catch (error) {
    if (manualExpenseSubmissionUncertain && !manualExpenseRemoteId) {
      setManualExpenseSubmissionLocked(true);
      persistManualExpenseDraft();
      setManualExpenseStatus(
        `${error.message} Skúste „Overiť odoslanie“; systém najskôr skontroluje, či náklad vo Fakturuj.si vznikol.`,
        true,
      );
    } else {
      setManualExpenseStatus(error.message, true);
    }
  } finally {
    form.dataset.saving = "false";
    updateManualExpenseSendAvailability();
  }
}

function renderManualSupplierOptions() {
  const list = document.getElementById("manualSupplierPickerList");
  const search = document.getElementById("manualSupplierSearch").value.trim().toLocaleLowerCase("sk-SK");
  list.replaceChildren();
  const matches = manualExpenseSuppliers.filter((supplier) => [
    supplier.name,
    supplier.ico,
    supplier.dic,
    supplier.icDph,
  ].some((value) => String(value || "").toLocaleLowerCase("sk-SK").includes(search)));
  for (const supplier of matches) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "manual-supplier-option";
    option.dataset.supplierId = supplier.id;
    option.setAttribute("role", "option");
    option.setAttribute("aria-pressed", String(manualSupplierSelectedId === supplier.id));
    const name = document.createElement("strong");
    name.textContent = supplier.name;
    const details = document.createElement("span");
    details.textContent = [
      supplier.ico ? `IČO ${supplier.ico}` : "",
      supplier.dic ? `DIČ ${supplier.dic}` : "",
      supplier.remoteSupplierId ? "Priradený vo Fakturuj.si" : "Pri odoslaní sa založí alebo priradí vo Fakturuj.si",
    ].filter(Boolean).join(" · ");
    option.append(name, details);
    list.appendChild(option);
  }
  document.getElementById("useManualSupplier").disabled =
    !matches.some((supplier) => supplier.id === manualSupplierSelectedId);
  if (!matches.length) {
    const empty = document.createElement("p");
    empty.textContent = "Dodávatelia sa nenašli.";
    list.appendChild(empty);
  }
}

async function openManualSupplierPicker() {
  const dialog = document.getElementById("manualSupplierPickerDialog");
  const status = document.getElementById("manualSupplierPickerStatus");
  status.textContent = "Načítavam kontakty…";
  status.classList.remove("error");
  document.getElementById("manualSupplierSearch").value = "";
  manualSupplierSelectedId = document.getElementById("manualExpenseSupplierContactId").value;
  document.getElementById("manualSupplierPickerList").replaceChildren();
  document.getElementById("useManualSupplier").disabled = true;
  dialog.showModal();
  try {
    const response = await fetch(
      `/api/expenses/manual/suppliers?companyId=${encodeURIComponent(manualExpenseDraftCompanyId || activeExpenseCompanyId)}`,
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Dodávateľov sa nepodarilo načítať.");
    manualExpenseSuppliers = result.suppliers;
    status.textContent = "";
    renderManualSupplierOptions();
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("error");
  }
}

function selectManualSupplier() {
  const supplier = manualExpenseSuppliers.find((item) => item.id === manualSupplierSelectedId);
  if (!supplier) return;
  document.getElementById("manualExpenseSupplierContactId").value = supplier.id;
  setManualExpenseField("manualSupplierName", supplier.name);
  setManualExpenseField("manualSupplierIco", supplier.ico);
  setManualExpenseField("manualSupplierDic", supplier.dic);
  setManualExpenseField("manualSupplierIcDph", supplier.icDph);
  setManualExpenseField("manualSupplierAddress", supplier.address);
  setManualExpenseField("manualSupplierCity", supplier.city);
  setManualExpenseField("manualSupplierPostalCode", supplier.postalCode);
  setManualExpenseField("manualSupplierEmail", supplier.email);
  setManualExpenseField("manualSupplierIban", supplier.iban);
  setManualExpenseStatus(`Dodávateľ ${supplier.name} je vložený.`);
  const picker = document.getElementById("manualSupplierPickerDialog");
  if (picker.open) picker.close();
  persistManualExpenseDraft();
}

function openManualContactDialog(forExpense) {
  if (!activeExpenseCompanyId) {
    showSyncStatus("Najprv vyberte firmu.", true);
    return;
  }
  manualContactTargetExpense = forExpense;
  const form = document.getElementById("manualContactForm");
  form.reset();
  renderManualContactCompanies();
  document.getElementById("manualContactCountry").value = "Slovensko";
  document.getElementById("manualContactRoleSupplier").checked = true;
  document.getElementById("manualContactStatus").textContent = "";
  document.getElementById("manualContactStatus").classList.remove("error");
  document.getElementById("manualContactDialog").showModal();
  document.getElementById("manualContactName").focus();
}

function renderManualContactCompanies() {
  const container = document.getElementById("manualContactCompanies");
  container.replaceChildren();
  const companySelector = document.getElementById("globalCompanySelect");
  for (const option of companySelector.options) {
    if (!option.value) continue;
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "manual-contact-company";
    checkbox.value = String(option.value);
    checkbox.checked = String(option.value) === String(activeExpenseCompanyId);
    const name = document.createElement("span");
    name.textContent = option.textContent.trim();
    label.append(checkbox, name);
    container.appendChild(label);
  }
}

function closeManualContactDialog() {
  document.getElementById("manualContactDialog").close();
}

async function lookupManualContactByIco() {
  const icoField = document.getElementById("manualContactIco");
  const ico = icoField.value.trim();
  const status = document.getElementById("manualContactStatus");
  const button = document.getElementById("lookupManualContactIco");
  if (!/^\d{8}$/.test(ico)) {
    status.textContent = "Zadajte platné 8-miestne slovenské IČO.";
    status.classList.add("error");
    return;
  }
  if (button.disabled) return;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10000);
  button.disabled = true;
  status.textContent = "Vyhľadávam údaje v Subjekt API…";
  status.classList.remove("error");
  try {
    const response = await fetch(
      `https://api.subjekt.sk/v1/entity/${encodeURIComponent(ico)}?country=sk`,
      { signal: controller.signal },
    );
    if (response.status === 404) {
      status.textContent = "IČO sa v Subjekt API nenašlo. To nepotvrdzuje neexistenciu firmy; údaje môžete zadať ručne.";
      status.classList.add("error");
      return;
    }
    if (response.status === 429) {
      const retryAfter = response.headers?.get("Retry-After");
      status.textContent = `Dosiahnutý limit požiadaviek na Subjekt API${retryAfter ? `; skúste znova o ${retryAfter} sek.` : ""}. Údaje môžete zadať ručne.`;
      status.classList.add("error");
      return;
    }
    if (!response.ok) {
      throw new Error(`Subjekt API vrátilo chybu (${response.status}).`);
    }

    const entity = await response.json();
    if (icoField.value.trim() !== ico) {
      status.textContent = "IČO sa počas vyhľadávania zmenilo. Spustite vyhľadávanie znova.";
      status.classList.add("error");
      return;
    }

    const address = entity.address || {};
    const values = {
      manualContactName: entity.name,
      manualContactIco: entity.ico,
      manualContactDic: entity.dic,
      manualContactIcDph: entity.ic_dph,
      manualContactAddress: [address.street, address.building_no].filter(Boolean).join(" "),
      manualContactCity: address.city,
      manualContactZip: address.zip,
      manualContactCountry: address.country === "CZ" ? "Česko" : address.country === "SK" ? "Slovensko" : "",
    };
    for (const [id, value] of Object.entries(values)) {
      const field = document.getElementById(id);
      if (value != null && !field.value.trim()) field.value = String(value);
    }

    const sourceNames = { rpo: "RPO", fs: "Finančná správa SR", ruz: "Register účtovných závierok" };
    const source = sourceNames[entity.source_system] || entity.source_system || "register neuvedený";
    const taxSource = entity.dic_source_system
      ? `; DIČ/IČ DPH: ${sourceNames[entity.dic_source_system] || entity.dic_source_system}`
      : "";
    const country = String(entity.source_country || "sk").toUpperCase();
    const retrievedAt = new Date().toLocaleDateString("sk-SK");
    status.textContent = `Údaje zo Subjekt API (${country}, IČO ${ico}); zdroj: ${source}${taxSource}; načítané ${retrievedAt}. Informatívne údaje, pred uložením ich skontrolujte.`;
    status.classList.remove("error");
  } catch (error) {
    status.textContent = error.name === "AbortError"
      ? "Vyhľadávanie v Subjekt API vypršalo. Skúste znova alebo zadajte údaje ručne."
      : `${error.message || "Subjekt API nie je dostupné."} Údaje môžete zadať ručne.`;
    status.classList.add("error");
  } finally {
    window.clearTimeout(timeout);
    button.disabled = false;
  }
}

async function saveManualContact(event) {
  event.preventDefault();
  const form = document.getElementById("manualContactForm");
  if (form.dataset.saving === "true") return;
  const roles = [
    ...(document.getElementById("manualContactRoleClient").checked ? ["client"] : []),
    ...(document.getElementById("manualContactRoleSupplier").checked ? ["supplier"] : []),
  ];
  if (!roles.length) {
    const status = document.getElementById("manualContactStatus");
    status.textContent = "Vyberte aspoň jednu rolu: klient alebo dodávateľ.";
    status.classList.add("error");
    return;
  }
  const fields = {
    name: "manualContactName",
    ico: "manualContactIco",
    dic: "manualContactDic",
    icDph: "manualContactIcDph",
    address: "manualContactAddress",
    city: "manualContactCity",
    zip: "manualContactZip",
    country: "manualContactCountry",
    email: "manualContactEmail",
    phone: "manualContactPhone",
    iban: "manualContactIban",
    swift: "manualContactSwift",
    defaultNote: "manualContactDefaultNote",
    internalNote: "manualContactInternalNote",
    finalName: "manualContactFinalName",
    finalAddress: "manualContactFinalAddress",
    finalCity: "manualContactFinalCity",
    finalZip: "manualContactFinalZip",
  };
  const payload = {
    companyId: activeExpenseCompanyId,
    roles,
    allowedCompanies: [...document.querySelectorAll("#manualContactCompanies .manual-contact-company:checked")]
      .map((checkbox) => checkbox.value),
    ...Object.fromEntries(Object.entries(fields).map(([field, id]) => [
      field,
      document.getElementById(id).value.trim(),
    ])),
  };
  const status = document.getElementById("manualContactStatus");
  const button = document.getElementById("saveManualContact");
  form.dataset.saving = "true";
  button.disabled = true;
  status.textContent = "Ukladám kontakt…";
  status.classList.remove("error");
  try {
    const response = await fetch("/api/expenses/manual/contacts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Kontakt sa nepodarilo vytvoriť.");
    const client = result.client;
    if (client.roles.includes("supplier")) {
      const supplier = {
        id: String(client.id),
        name: client.name,
        ico: client.ico || "",
        dic: client.dic || "",
        icDph: client.icDph || "",
        address: client.address || "",
        city: client.city || "",
        postalCode: client.zip || "",
        email: client.email || "",
        iban: client.iban || "",
        remoteSupplierId: "",
      };
      manualExpenseSuppliers = [
        ...manualExpenseSuppliers.filter((item) => item.id !== supplier.id),
        supplier,
      ].sort((left, right) => left.name.localeCompare(right.name, "sk"));
      if (manualContactTargetExpense && document.getElementById("manualExpenseDialog").open) {
        manualSupplierSelectedId = supplier.id;
        selectManualSupplier();
      }
    }
    closeManualContactDialog();
    if (manualContactTargetExpense && client.roles.includes("supplier")) {
      setManualExpenseStatus(`Kontakt ${client.name} bol vytvorený a vložený ako dodávateľ.`);
    } else {
      showSyncStatus(`Kontakt ${client.name} bol vytvorený.`);
    }
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("error");
  } finally {
    form.dataset.saving = "false";
    button.disabled = false;
  }
}

async function editExpense() {
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt) return;
  if (expenseMutationLockReason(activeExpenseDetail)) {
    return setExpenseDialogStatus(expenseMutationLockReason(activeExpenseDetail), true);
  }
  const expense = activeExpenseDetail;
  if (expense.localOnly) {
    document.getElementById("expenseDialog").close();
    openManualExpenseDialog(expense);
    return;
  }
  const values = {
    editExpenseName: expense.name,
    editExpenseInvoiceNumber: expense.supplierInvoiceNumber,
    editExpensePrice: expense.price,
    editExpenseVat: expense.vatAmount,
    editExpenseCurrency: expense.currency || "EUR",
    editExpenseState: expense.state || "NOT_PAID",
    editExpenseIssueDate: dateInputValue(expense.issueDate),
    editExpenseDueDate: dateInputValue(expense.dueDate),
    editExpenseDeliveryDate: dateInputValue(expense.deliveryDate),
    editExpenseReceivedAt: dateInputValue(expense.receivedAt),
    editExpenseVariableSymbol: expense.variableSymbol,
    editExpensePaymentMethod: expense.paymentMethod || "",
    editExpenseDescription: expense.description,
  };
  Object.entries(values).forEach(([id, value]) => {
    document.getElementById(id).value = value == null ? "" : String(value);
  });

  const supplierSelect = document.getElementById("editExpenseSupplier");
  supplierSelect.replaceChildren(new Option("Dodávateľa nemením", ""));
  try {
    const response = await fetch(`/api/expenses/suppliers?companyId=${encodeURIComponent(activeExpenseCompanyId)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Dodávateľov sa nepodarilo načítať.");
    result.suppliers.forEach((supplier) => {
      supplierSelect.appendChild(new Option(
        `${supplier.name}${supplier.ico ? ` · IČO ${supplier.ico}` : ""}${supplier.dic ? ` · DIČ ${supplier.dic}` : ""}`,
        supplier.id,
      ));
    });
    if (expense.localSupplierOverride?.id) {
      supplierSelect.value = expense.localSupplierOverride.id;
    }
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  }

  document.getElementById("expenseDetailsPanel").hidden = true;
  document.getElementById("expenseEditForm").hidden = false;
  document.getElementById("editExpenseButton").hidden = true;
}

function cancelExpenseEdit() {
  document.getElementById("expenseEditForm").hidden = true;
  document.getElementById("expenseDetailsPanel").hidden = false;
  if (activeExpenseDetail) renderExpensePaymentState(activeExpenseDetail);
  setExpenseDialogStatus("");
}

function addStringChange(changes, fieldId, apiField, currentValue, clearValue = "") {
  const value = document.getElementById(fieldId).value.trim();
  const current = currentValue == null ? "" : String(currentValue);
  if (value !== current) changes[apiField] = value || clearValue;
}

function addDateChange(changes, fieldId, apiField, currentValue, nullable) {
  const value = document.getElementById(fieldId).value;
  const current = dateInputValue(currentValue);
  if (value === current) return;
  if (!value && nullable) {
    changes[apiField] = null;
    return;
  }
  if (!value) {
    throw new Error("Dátum vystavenia alebo splatnosti sa cez API nedá vymazať.");
  }
  const epoch = dateInputEpoch(value);
  if (epoch == null) throw new Error(`Dátum v poli ${fieldId} nie je platný.`);
  changes[apiField] = epoch;
}

async function saveExpenseEdit(event) {
  event.preventDefault();
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt) return;
  if (expenseMutationLockReason(activeExpenseDetail)) {
    return setExpenseDialogStatus(expenseMutationLockReason(activeExpenseDetail), true);
  }
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  setExpenseDialogStatus("Ukladám zmeny…");
  try {
    const expense = activeExpenseDetail;
    const changes = {};
    addStringChange(changes, "editExpenseName", "name", expense.name);
    addStringChange(changes, "editExpenseInvoiceNumber", "supplierInvoiceNumber", expense.supplierInvoiceNumber);
    addStringChange(changes, "editExpenseCurrency", "currency", expense.currency);
    addStringChange(changes, "editExpenseVariableSymbol", "variableSymbol", expense.variableSymbol);
    addStringChange(changes, "editExpenseDescription", "description", expense.description);
    const priceValue = document.getElementById("editExpensePrice").value;
    if (!priceValue || !Number.isFinite(Number(priceValue))) throw new Error("Zadajte platnú sumu nákladu.");
    if (Number(priceValue) !== Number(expense.price)) changes.price = Number(priceValue);

    const vatValue = document.getElementById("editExpenseVat").value;
    if (vatValue === "" && expense.vatAmount != null) {
      throw new Error("Sumu DPH nemožno cez API vymazať; zadajte hodnotu alebo ju ponechajte.");
    }
    if (vatValue !== "" && (!Number.isFinite(Number(vatValue)) || Number(vatValue) < 0)) {
      throw new Error("Zadajte platnú sumu DPH.");
    }
    if (vatValue !== "" && Number(vatValue) !== Number(expense.vatAmount)) {
      changes.vatAmount = Number(vatValue);
    }
    const state = document.getElementById("editExpenseState").value;
    if (state !== expense.state) changes.state = state;
    addDateChange(changes, "editExpenseIssueDate", "issueDate", expense.issueDate, false);
    addDateChange(changes, "editExpenseDueDate", "dueDate", expense.dueDate, false);
    addDateChange(changes, "editExpenseDeliveryDate", "deliveryDate", expense.deliveryDate, true);
    addDateChange(changes, "editExpenseReceivedAt", "receivedAt", expense.receivedAt, true);
    const paymentMethod = document.getElementById("editExpensePaymentMethod").value;
    if (paymentMethod !== (expense.paymentMethod || "")) changes.paymentMethod = paymentMethod || null;
    const supplierId = document.getElementById("editExpenseSupplier").value;
    if (supplierId && supplierId !== expense.localSupplierOverride?.id) changes.supplierId = supplierId;
    if (Object.keys(changes).length === 0) {
      setExpenseDialogStatus("Nie sú zadané žiadne zmeny.");
      return;
    }

    const response = await fetch(`/api/expenses/${encodeURIComponent(expense.remoteId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId: activeExpenseCompanyId, changes }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Náklad sa nepodarilo upraviť.");
    activeExpenseDetail = {
      ...result.expense,
      companyId: activeExpenseCompanyId,
      remoteId: expense.remoteId,
    };
    await loadExpenses();
    document.getElementById("expenseEditForm").hidden = true;
    document.getElementById("expenseDetailsPanel").hidden = false;
    renderExpenseDetail();
    setExpenseDialogStatus("Náklad bol aktualizovaný vo Fakturuj.si.");
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  } finally {
    submitButton.disabled = false;
  }
}

async function changeExpensePaymentState(state) {
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt) return;
  if (expenseMutationLockReason(activeExpenseDetail)) {
    return setExpenseDialogStatus(expenseMutationLockReason(activeExpenseDetail), true);
  }
  if (!["NOT_PAID", "PARTIALLY_PAID", "PAID"].includes(state)) {
    return setExpenseDialogStatus("Vybraný stav úhrady nie je podporovaný.", true);
  }

  const paidAt = state === "PAID"
    ? dateInputEpoch(document.getElementById("expensePaidAtInput").value)
    : null;
  if (state === "PAID" && paidAt == null) {
    return setExpenseDialogStatus("Vyberte platný dátum úhrady.", true);
  }
  const button = document.getElementById("saveExpenseStateButton");
  button.disabled = true;
  setExpenseDialogStatus("Ukladám stav úhrady…");
  try {
    const expense = activeExpenseDetail;
    const response = await fetch(`/api/expenses/${encodeURIComponent(expense.remoteId)}/state`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyId: activeExpenseCompanyId,
        state,
        ...(paidAt == null ? {} : { paidAt }),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Stav úhrady sa nepodarilo zmeniť.");
    activeExpenseDetail = {
      ...expense,
      ...result.expense,
      companyId: activeExpenseCompanyId,
      remoteId: expense.remoteId,
    };
    renderExpenseDetail();
    try {
      await loadExpenses();
    } catch (error) {
      setExpenseDialogStatus(`Stav sa zmenil, ale zoznam sa nepodarilo obnoviť: ${error.message}`, true);
      return;
    }
    setExpenseDialogStatus(`Stav úhrady bol zmenený na „${expenseStateLabel(state)}“.`);
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  } finally {
    updateExpenseStateActions();
  }
}

async function loadExpenses() {
  if (!activeExpenseCompanyId) {
    document.getElementById("expensesTableBody").replaceChildren();
    showSyncStatus("Vyberte firmu.");
    return;
  }

  const response = await fetch(`/api/expenses?companyId=${encodeURIComponent(activeExpenseCompanyId)}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Náklady sa nepodarilo načítať.");
  expenses = Array.isArray(data.expenses) ? data.expenses : [];
  expenseAttachments = Array.isArray(data.attachments) ? data.attachments : [];
  const integrations = data.integrations || {};
  activeExpenseApiEnabled = Boolean(integrations.api);
  updateManualExpenseSendAvailability();
  const integrationParts = [
    `API Fakturuj.si: ${integrations.api ? "zapnuté" : "nenakonfigurované"}`,
    `IMAP archív: ${integrations.imap ? "zapnutý" : "nenakonfigurovaný"}`,
  ];
  document.getElementById("integrationStatus").textContent = integrationParts.join(" · ");
  const lastSync = [
    data.sync?.apiAt ? `API ${formatDate(data.sync.apiAt)}` : "",
    data.sync?.imapAt ? `IMAP ${formatDate(data.sync.imapAt)}` : "",
  ].filter(Boolean).join(" · ");
  const syncErrors = [data.sync?.apiError, data.sync?.imapError].filter(Boolean);
  showSyncStatus(syncErrors.length ? syncErrors.join(" · ") : (lastSync ? `Posledná synchronizácia: ${lastSync}` : ""));
  if (syncErrors.length) document.getElementById("syncStatus").classList.add("error");
  renderExpenses();
  renderUnlinkedAttachments();
}

async function syncNow() {
  if (!activeExpenseCompanyId) return showSyncStatus("Vyberte firmu.", true);
  const button = document.getElementById("syncButton");
  button.disabled = true;
  showSyncStatus("Synchronizujem API a IMAP…");
  try {
    const response = await fetch("/api/expenses/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId: activeExpenseCompanyId }),
    });
    const result = await response.json();
    if (!response.ok) {
      const channelErrors = Object.values(result.channels || {})
        .map((channel) => channel.error)
        .filter(Boolean);
      await loadExpenses();
      throw new Error(channelErrors.join(" · ") || result.error || "Synchronizácia zlyhala.");
    }
    const counts = [
      result.channels?.api?.count != null ? `náklady ${result.channels.api.count}` : "",
      result.channels?.contacts
        ? `dodávatelia: ${result.channels.contacts.imported} noví, ${result.channels.contacts.linked} prepojení`
        : "",
      result.channels?.imap?.count != null ? `prílohy ${result.channels.imap.count}` : "",
    ].filter(Boolean);
    let statusMessage = counts.length
      ? `Synchronizácia dokončená: ${counts.join(", ")}.`
      : "Synchronizácia dokončená.";
    if (result.channels?.imap?.moreAvailable) {
      statusMessage += " Ďalšie e-maily sa spracujú pri ďalšej synchronizácii.";
    }
    const hasWarnings = Boolean(result.warnings?.length);
    if (hasWarnings) {
      statusMessage += ` Upozornenie: ${result.warnings.join(" · ")}`;
    }
    await loadExpenses();
    showSyncStatus(statusMessage, hasWarnings);
  } catch (error) {
    showSyncStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function linkAttachment(event) {
  const button = event.target.closest("[data-link-attachment]");
  if (!button) return;
  const row = button.closest("tr");
  const remoteId = row.querySelector("select")?.value;
  if (!remoteId) return showSyncStatus("Najprv vyberte náklad.", true);
  button.disabled = true;
  try {
    const response = await fetch(`/api/expenses/attachments/${encodeURIComponent(button.dataset.linkAttachment)}/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId: activeExpenseCompanyId, remoteId }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Prílohu sa nepodarilo priradiť.");
    await loadExpenses();
  } catch (error) {
    showSyncStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
}
