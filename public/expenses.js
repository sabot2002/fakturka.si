let expenses = [];
let expenseAttachments = [];
let activeExpenseCompanyId = "";
let activeExpenseDetail = null;

document.addEventListener("DOMContentLoaded", async () => {
  try {
    await window.globalCompanyReady;
    const companySelector = document.getElementById("globalCompanySelect");
    if (!companySelector) throw new Error("Výber firmy nie je dostupný.");
    activeExpenseCompanyId = companySelector.value;
    window.addEventListener("global-company-change", (event) => {
      activeExpenseCompanyId = String(event.detail?.companyId || "");
      void loadExpenses().catch((error) => showSyncStatus(error.message, true));
    });
    document.getElementById("syncButton").addEventListener("click", syncNow);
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
    document.getElementById("editExpenseButton").addEventListener("click", editExpense);
    document.getElementById("cancelExpenseEdit").addEventListener("click", cancelExpenseEdit);
    document.getElementById("expenseEditForm").addEventListener("submit", saveExpenseEdit);
    document.getElementById("markExpensePaidButton").addEventListener("click", () => changeExpensePaymentState("PAID"));
    document.getElementById("markExpenseUnpaidButton").addEventListener("click", () => changeExpensePaymentState("NOT_PAID"));
    document.getElementById("deleteExpenseButton").addEventListener("click", deleteExpenseFromFakturuj);
    await loadExpenses();
  } catch (error) {
    showSyncStatus(error.message, true);
  }
});

function showSyncStatus(message, isError = false) {
  const status = document.getElementById("syncStatus");
  status.textContent = message || "";
  status.classList.toggle("error", isError);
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
  const company = expense.company;
  if (company && typeof company === "object") return company.title || "—";
  return "—";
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
    appendTextCell(row, formatDate(expense.issueDate));
    const nameCell = appendTextCell(row, expenseName(expense));
    if (expense.company && typeof expense.company === "object" && expense.company.title) {
      const subject = document.createElement("span");
      subject.className = "muted";
      subject.textContent = `${expense.localSupplierOverride?.name ? `Dodávateľ: ${expense.localSupplierOverride.name} · ` : ""}Subjekt: ${expense.company.title}`;
      nameCell.appendChild(subject);
    }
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
    appendTextCell(row, formatDate(expense.dueDate));
    const stateCell = document.createElement("td");
    stateCell.appendChild(makeBadge(expenseStateLabel(expense.state)));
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

function addExpenseDetailSection(container, title, values) {
  const visibleValues = values.filter(([, value]) =>
    value !== undefined && value !== null && value !== "" && value !== "—",
  );
  if (visibleValues.length === 0) return;
  const section = document.createElement("section");
  section.className = "expense-detail-section";
  const heading = document.createElement("h4");
  heading.textContent = title;
  const fields = document.createElement("dl");
  fields.className = "expense-detail-grid";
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
  const badge = document.getElementById("expenseStateBadge");
  const state = expense.state || "NOT_PAID";
  badge.textContent = expenseStateLabel(state);
  badge.classList.remove("is-paid", "is-partial", "is-unpaid");
  badge.classList.add(state === "PAID" ? "is-paid" : state === "PARTIALLY_PAID" ? "is-partial" : "is-unpaid");

  const paid = state === "PAID";
  const deleted = Boolean(expense.remoteDeletedAt);
  const paidAtText = document.getElementById("expensePaidAtText");
  paidAtText.textContent = paid && expense.paidAt
    ? `Zaplatené dňa ${formatDate(expense.paidAt)}`
    : "";
  document.getElementById("expensePaidAtInput").value =
    dateInputValue(expense.paidAt) || todayInputDate();
  document.getElementById("expenseMarkPaidControls").hidden = paid || deleted;
  document.getElementById("markExpensePaidButton").disabled = deleted;
  document.getElementById("markExpenseUnpaidButton").hidden = !paid || deleted;
  document.getElementById("editExpenseButton").hidden = deleted;
  document.getElementById("deleteExpenseButton").hidden =
    deleted || localExpenseAttachments(expense).length === 0;
}

function localExpenseAttachments(expense) {
  const remoteId = expense.remoteId || expense._id || expense.id;
  return expenseAttachments.filter((attachment) => attachment.remoteId === remoteId);
}

function renderExpenseDocumentPane(expense, attachments) {
  const preview = document.getElementById("expenseDocumentPreview");
  const list = document.getElementById("expenseDocumentList");
  preview.replaceChildren();
  list.replaceChildren();

  if (attachments.length === 0) {
    const empty = document.createElement("p");
    empty.className = "expense-document-empty";
    empty.textContent = expense.file != null
      ? "Fakturuj.si eviduje súbor, ale API dokumentácia zatiaľ nepotvrdzuje jeho stiahnutie. Na lokálnu archiváciu ho stiahnite vo Fakturuj.si alebo zapnite IMAP archív."
      : "K tomuto nákladu zatiaľ nemáme lokálne archivovaný dokument.";
    preview.appendChild(empty);
    return;
  }

  const previewable = attachments.find((attachment) => attachment.contentType === "application/pdf")
    || attachments.find((attachment) => String(attachment.contentType || "").startsWith("image/"));
  if (previewable?.contentType === "application/pdf") {
    const frame = document.createElement("iframe");
    frame.src = attachmentContentUrl(previewable);
    frame.title = `Náhľad dokumentu ${previewable.filename}`;
    frame.loading = "lazy";
    preview.appendChild(frame);
  } else if (previewable) {
    const image = document.createElement("img");
    image.src = attachmentContentUrl(previewable);
    image.alt = `Náhľad dokumentu ${previewable.filename}`;
    preview.appendChild(image);
  } else {
    const note = document.createElement("p");
    note.className = "expense-document-empty";
    note.textContent = "Originálny XML alebo ZIP súbor je dostupný na stiahnutie.";
    preview.appendChild(note);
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

function renderExpenseDetail() {
  if (!activeExpenseDetail) return;
  const expense = activeExpenseDetail;
  const fields = document.getElementById("expenseDetailsList");
  fields.replaceChildren();
  addExpenseDetailSection(fields, "Doklad", [
    ["Názov nákladu", expense.name],
    ["Subjekt / odberateľ", displayRelation(expense.company)],
    ["Dodávateľ", expense.localSupplierOverride?.name],
    ["Typ dokladu", expenseTypeLabel(expense.type)],
    ["Číslo nákladu", expense.expenseNumber],
    ["Číslo faktúry dodávateľa", expense.supplierInvoiceNumber],
    ["Variabilný symbol", expense.variableSymbol],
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
  ]);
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
  document.getElementById("expenseDialogTitle").textContent = expense.name || "Detail nákladu";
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

async function editExpense() {
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt) return;
  const expense = activeExpenseDetail;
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
        `${supplier.name}${supplier.ico ? ` · IČO ${supplier.ico}` : ""}`,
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
}

function cancelExpenseEdit() {
  document.getElementById("expenseEditForm").hidden = true;
  document.getElementById("expenseDetailsPanel").hidden = false;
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
    document.getElementById("expenseDialogTitle").textContent = activeExpenseDetail.name || "Detail nákladu";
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
  if (!["NOT_PAID", "PAID"].includes(state)) {
    return setExpenseDialogStatus("Vybraný stav úhrady nie je podporovaný.", true);
  }

  const paidAt = state === "PAID"
    ? dateInputEpoch(document.getElementById("expensePaidAtInput").value)
    : null;
  if (state === "PAID" && paidAt == null) {
    return setExpenseDialogStatus("Vyberte platný dátum úhrady.", true);
  }
  if (state === "NOT_PAID" && !window.confirm("Vrátiť náklad do stavu nezaplatené?")) return;

  const buttonId = state === "PAID" ? "markExpensePaidButton" : "markExpenseUnpaidButton";
  const button = document.getElementById(buttonId);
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
    button.disabled = false;
  }
}

async function deleteExpenseFromFakturuj() {
  if (!activeExpenseDetail || activeExpenseDetail.remoteDeletedAt) return;
  const confirmed = window.confirm(
    "Natrvalo odstrániť celý náklad z Fakturuj.si? Lokálne uložené údaje a prílohy zostanú zachované. Fakturuj.si môže súbor iba odpojiť, takže sa tým nemusí uvoľniť úložisko.",
  );
  if (!confirmed) return;
  const button = document.getElementById("deleteExpenseButton");
  button.disabled = true;
  setExpenseDialogStatus("Odstraňujem náklad z Fakturuj.si…");
  try {
    const response = await fetch(`/api/expenses/${encodeURIComponent(activeExpenseDetail.remoteId)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId: activeExpenseCompanyId }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Náklad sa nepodarilo odstrániť.");
    activeExpenseDetail.remoteDeletedAt = new Date().toISOString();
    await loadExpenses();
    renderExpenseDetail();
    setExpenseDialogStatus(result.message || "Náklad bol odstránený z Fakturuj.si.");
  } catch (error) {
    setExpenseDialogStatus(error.message, true);
  } finally {
    button.disabled = false;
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
