let expenses = [];
let expenseAttachments = [];
let activeExpenseFilter = "all";
let activeExpenseCompanyId = "";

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
        activeExpenseFilter = button.dataset.filter;
        document.querySelectorAll(".expense-tab").forEach((tab) => {
          const selected = tab === button;
          tab.classList.toggle("active", selected);
          tab.setAttribute("aria-selected", String(selected));
        });
        renderExpenses();
      });
    });
    document.getElementById("unlinkedTableBody").addEventListener("click", linkAttachment);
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

function createAttachmentLink(attachment) {
  const link = document.createElement("a");
  link.className = "file-link";
  link.href = `/api/expenses/attachments/${encodeURIComponent(attachment.id)}/content`;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = attachment.filename;
  return link;
}

function expenseSupplier(expense) {
  const company = expense.company;
  if (company && typeof company === "object") return company.title || company.companyName || "—";
  return expense.supplierName || expense.name || "—";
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

function renderExpenses() {
  const body = document.getElementById("expensesTableBody");
  body.replaceChildren();
  const query = document.getElementById("searchExpenses").value.trim().toLowerCase();
  const filtered = expenses.filter((expense) => {
    const source = String(expense.source || "").toUpperCase();
    if (activeExpenseFilter === "incoming" && source === "MANUAL") return false;
    if (!query) return true;
    return [
      expenseSupplier(expense),
      expense.name,
      expenseInvoiceNumber(expense),
      expense.description,
      expense.expenseNumber,
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  if (filtered.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 8;
    cell.className = "empty";
    cell.textContent = expenses.length ? "Pre zadané filtre sa nenašli žiadne náklady." : "Zatiaľ nie sú synchronizované žiadne náklady.";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  for (const expense of filtered) {
    const row = document.createElement("tr");
    appendTextCell(row, formatDate(expense.issueDate));
    appendTextCell(row, expenseSupplier(expense));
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
      documentsCell.textContent = "—";
    } else {
      expenseFiles.forEach((attachment) => documentsCell.appendChild(createAttachmentLink(attachment)));
    }
    row.appendChild(documentsCell);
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
      const label = `${expenseSupplier(expense)} · ${expenseInvoiceNumber(expense)} · ${formatMoney(expense.price, expense.currency || "EUR")}`;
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
      throw new Error(channelErrors.join(" · ") || result.error || "Synchronizácia zlyhala.");
    }
    const counts = [
      result.channels?.api?.count != null ? `náklady ${result.channels.api.count}` : "",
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
