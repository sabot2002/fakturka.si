// quotation_ui.js

const currentVatRates = [0, 5, 19, 23];
const knownVatPayerTypes = [
  "NON_VAT_PAYER",
  "VAT_PAYER",
  "SECTION_7",
  "SECTION_7A",
  "SECTION_7_AND_7A",
];

function getEditorCompany() {
  const companyId = document.getElementById("companySelect")?.value;
  return (String(currentCompanySnapshot?.id) === String(companyId) ? currentCompanySnapshot : null)
    || allCompanies.find((company) => String(company.id) === String(companyId))
    || null;
}

function getDocumentCompanySnapshot(company = getEditorCompany()) {
  if (!company) return null;
  const userSettings = appSettings.users?.[currentUserSession?.key] || {};
  const companySettings = appSettings.perCompany?.[String(company.id)] || {};
  return {
    ...company,
    contactPerson: company.contactPerson
      || userSettings.contactPerson
      || userSettings.name
      || currentUserSession?.name
      || "",
    contactEmail: company.contactEmail
      || company.email
      || userSettings.email
      || currentUserSession?.email
      || companySettings.smtpFrom
      || companySettings.smtpUser
      || "",
    contactPhone: company.contactPhone
      || company.phone
      || userSettings.phone
      || currentUserSession?.phone
      || "",
  };
}

function formatPartyDetails(party, isCompany = false) {
  if (!party) return "";
  const company = isCompany ? getDocumentCompanySnapshot(party) : party;
  const address = [
    company.address,
    [company.zip, company.city].filter(Boolean).join(" "),
    company.country,
  ].filter(Boolean).join(", ");
  const details = [
    `IČO: ${company.ico || "-"}`,
    `DIČ: ${company.dic || "-"}`,
    `IČ DPH: ${company.icDph || "-"}`,
    `Adresa: ${address || "-"}`,
  ];
  if (isCompany && company.contactPerson) details.push(`Kontakt: ${company.contactPerson}`);
  details.push(`E-mail: ${isCompany ? company.contactEmail || "-" : company.email || "-"}`);
  details.push(`Telefón: ${isCompany ? company.contactPhone || "-" : company.phone || "-"}`);
  if (company.iban) details.push(`IBAN: ${company.iban}`);
  if (company.swift) details.push(`SWIFT: ${company.swift}`);
  if (company.bankConnection) details.push(`Banka: ${company.bankConnection}`);
  return details.join("\n");
}

function getEditorVatStatus(company = getEditorCompany()) {
  return String(company?.vatPayerType || "").toUpperCase();
}

function isEditorVatStatusConfigured(company = getEditorCompany()) {
  return knownVatPayerTypes.includes(getEditorVatStatus(company));
}

function isEditorVatPayer(company = getEditorCompany()) {
  const status = getEditorVatStatus(company);
  if (knownVatPayerTypes.includes(status)) return status === "VAT_PAYER";
  return Boolean(String(company?.icDph || "").trim());
}

function isEditorNonVatPayer(company = getEditorCompany()) {
  const status = getEditorVatStatus(company);
  return knownVatPayerTypes.includes(status) && status !== "VAT_PAYER";
}

function getEditorVatStatusNote(company = getEditorCompany()) {
  switch (getEditorVatStatus(company)) {
    case "NON_VAT_PAYER":
      return "Nie sme platiteľom DPH.";
    case "SECTION_7":
      return "Osoba registrovaná podľa § 7 zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    case "SECTION_7A":
      return "Osoba registrovaná podľa § 7a zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    case "SECTION_7_AND_7A":
      return "Osoba registrovaná podľa § 7 a § 7a zákona č. 222/2004 Z. z.; nie je platiteľom DPH.";
    default:
      return "";
  }
}

function isLegacyVatStatusNote(value) {
  return [
    "nie sme platca dph",
    "nie sme platcami dph",
    "nie sme platiteľ dph",
    "nie sme platiteľom dph",
  ].includes(String(value || "").trim().toLowerCase().replace(/\.$/, ""));
}

function getVatRateOptions(selectedRate = 0) {
  const rates = isEditorNonVatPayer() ? [0] : [...currentVatRates];
  const normalizedRate = Number(selectedRate);
  if (Number.isFinite(normalizedRate) && !rates.includes(normalizedRate)) rates.push(normalizedRate);
  return rates
    .sort((left, right) => left - right)
    .map((rate) => `<option value="${rate}" ${rate === normalizedRate ? "selected" : ""}>${rate}%</option>`)
    .join("");
}

function applyVatProfileToEditor() {
  const company = getEditorCompany();
  const warning = document.getElementById("vatProfileWarning");
  if (warning) {
    warning.style.display = company && !isEditorVatStatusConfigured(company) ? "block" : "none";
  }
  const nonVatPayer = isEditorNonVatPayer(company);
  document.querySelectorAll("#itemsBody .item-vat").forEach((select) => {
    if (nonVatPayer) select.value = "0";
    const itemRow = select.closest("tr");
    const grouped = itemRow?.classList.contains("grouped-row");
    const documentLocked = Boolean(isDocLocked);
    const selectedRate = select.value || 0;
    select.innerHTML = getVatRateOptions(selectedRate);
    select.value = String(selectedRate);
    select.disabled = nonVatPayer || grouped || documentLocked;
  });

  document.querySelectorAll(".vat-column, .vat-print-column").forEach((column) => {
    column.style.display = nonVatPayer ? "none" : "";
  });
  const editorVatSummaryRow = document.getElementById("editorVatSummaryRow");
  const printVatSummaryRow = document.getElementById("p-vat-summary-row");
  if (editorVatSummaryRow) editorVatSummaryRow.style.display = nonVatPayer ? "none" : "";
  if (printVatSummaryRow) printVatSummaryRow.style.display = nonVatPayer ? "none" : "flex";
  const priceHeader = document.getElementById("itemPriceHeading");
  const totalHeader = document.getElementById("itemTotalHeading");
  if (priceHeader) priceHeader.textContent = nonVatPayer ? "Cena" : "Cena bez DPH";
  if (totalHeader) totalHeader.textContent = nonVatPayer ? "Spolu" : "Spolu s DPH";
  const printPriceHeader = document.getElementById("print-price-heading");
  const printTotalHeader = document.getElementById("print-total-heading");
  if (printPriceHeader) printPriceHeader.innerHTML = nonVatPayer ? "Cena / MJ" : "Cena<br />bez DPH / MJ";
  if (printTotalHeader) printTotalHeader.innerHTML = nonVatPayer ? "Spolu" : "Cena<br />s DPH";
  const subtotalLabel = document.getElementById("subtotalLabel");
  if (subtotalLabel) subtotalLabel.textContent = docType === "DP"
    ? "Základ dobropisu:"
    : nonVatPayer
      ? "Medzisúčet:"
      : docType === "ZP" ? "Hodnota položiek (bez DPH):" : "Medzisúčet (bez DPH):";
  const printTotalLabel = document.getElementById("p-grandtotal-label");
  if (printTotalLabel && docType !== "ZP" && docType !== "DDP") {
    printTotalLabel.textContent = docType === "DP"
      ? "SUMA DOBROPISU"
      : nonVatPayer ? "CELKOVÁ SUMA" : "CELKOVÁ SUMA s DPH";
  }
}

function getDisplayId(id) {
  if (!id) return "Koncept";
  const document = allDocsForCheck?.find((doc) => {
    const internalId = `${doc.companyId}_${doc.number}`;
    const remoteId = doc.remoteNumber ? `${doc.companyId}_${doc.remoteNumber}` : null;
    return String(id) === internalId || String(id) === remoteId;
  });
  return document?.displayNumber || document?.remoteNumber || id.split("_").pop();
}
function formatDate(dateStr, formatStr) {
  if (!dateStr) return "-";
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  return formatStr.toUpperCase().replace("YYYY", parts[0]).replace("MM", parts[1]).replace("DD", parts[2]);
}
function renderList(type, items) {
  const container = document.getElementById(type + "List");
  container.innerHTML = "";
  if (items.length === 0) {
    container.innerHTML = '<div style="padding: 15px; text-align: center; color: #666;">Žiadne položky na výber.</div>';
    return;
  }
  items.forEach((item) => {
    const div = document.createElement("div");
    div.className = "list-item";
    const name = document.createElement("div");
    name.className = "list-item-name";
    name.textContent = item.name || "";
    const details = document.createElement("div");
    details.className = "list-item-details";
    details.textContent = formatPartyDetails(item, type === "company");
    div.append(name, details);
    div.onclick = () => selectItem(type, item);
    container.appendChild(div);
  });
}
function filterList(type) {
  const query = document.getElementById(type + "Search").value.toLowerCase().trim();
  let source = [];
  if (type === "client") {
    const searchAll = document.getElementById("searchAllClients") ? document.getElementById("searchAllClients").checked : false;
    source = searchAll ? allClients : (typeof currentAllowedClients !== "undefined" ? currentAllowedClients : allClients);
  } else { source = allCompanies; }
  if (query.length === 0) { renderList(type, source); return; }
  const filtered = source.filter((item) => (item.name && item.name.toLowerCase().includes(query)) || (item.ico && item.ico.toLowerCase().includes(query)) || (item.dic && item.dic.toLowerCase().includes(query)));
  renderList(type, filtered);
}
function selectItem(type, item) {
  if (type === "client") {
    document.getElementById("clientSelect").value = item.id;
    document.getElementById("previewClientName").textContent = item.name;
    document.getElementById("previewClientDetails").textContent = formatPartyDetails(item);
    closeModal("clientModal");
  } else {
    document.getElementById("companySelect").value = item.id;
    document.getElementById("previewCompanyName").textContent = item.name;
    document.getElementById("previewCompanyDetails").textContent = formatPartyDetails(item, true);
    closeModal("companyModal");
    if (typeof filterClientsForCompany === "function") filterClientsForCompany(item.id);
    if (!currentSavedId && typeof setDefaultDates === "function") setDefaultDates(item.id, docType);
    applyVatProfileToEditor();
    calculateTotals();
    updatePreviewsFromData();
  }
  if (!currentSavedId) saveDraft();
}
function updatePreviewsFromData() {
  const cId = document.getElementById("companySelect").value;
  const clId = document.getElementById("clientSelect").value;
  const company = getEditorCompany();
  applyVatProfileToEditor();
  if (company) {
    document.getElementById("previewCompanyName").textContent = company.name;
    document.getElementById("previewCompanyDetails").textContent = formatPartyDetails(company, true);
  } else {
    document.getElementById("previewCompanyName").textContent = "-- Nevybraná firma --";
    document.getElementById("previewCompanyDetails").textContent = "";
  }
  const client = (String(currentClientSnapshot?.id) === String(clId) ? currentClientSnapshot : null)
    || allClients.find((c) => String(c.id) === String(clId));
  if (client) {
    document.getElementById("previewClientName").textContent = client.name;
    document.getElementById("previewClientDetails").textContent = formatPartyDetails(client);
  } else {
    document.getElementById("previewClientName").textContent = "-- Nevybraný zákazník --";
    document.getElementById("previewClientDetails").textContent = "";
  }
}

function returnToDocumentList() {
  const tab = window.dashboardTabForDocumentType?.(docType) || "all";
  window.location.href = `/dashboard.html?tab=${encodeURIComponent(tab)}`;
  return false;
}
function toggleAll(source) { document.querySelectorAll(".select-item").forEach((cb) => { if (!cb.disabled) cb.checked = source.checked; }); }

function addRow() {
  const tbody = document.getElementById("itemsBody");
  const tr = document.createElement("tr");
  const defaultVatRate = isEditorVatPayer() ? 23 : 0;
  tr.innerHTML = `
      <td><input type="checkbox" class="select-item"></td>
      <td><input type="text" class="item-code" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
      <td><input type="text" placeholder="Kód alebo názov..." class="item-desc" oninput="handleItemSearch(this); if(!currentSavedId) saveDraft();" autocomplete="off"></td>
      <td><input type="number" value="1" min="${docType === "DP" ? "0.01" : "1"}" step="${docType === "DP" ? "0.01" : "1"}" class="item-qty" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td><input type="text" value="ks" class="item-unit" onchange="if(!currentSavedId) saveDraft();"></td>
      <td><input type="number" value="0.00" step="0.01" min="0" class="item-price" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td><input type="number" value="0" min="0" max="100" class="item-discount" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td class="vat-column"><select class="item-vat" onchange="calculateTotals(); if(!currentSavedId) saveDraft();">${getVatRateOptions(defaultVatRate)}</select></td>
      <td class="item-total" style="font-weight: bold;">0.00 €</td>
      <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button></td>
  `;
  tbody.appendChild(tr);
  applyVatProfileToEditor();
  if (!currentSavedId) saveDraft();
}
function groupSelected() {
  const rows = document.querySelectorAll("#itemsBody tr");
  let selectedRows = [], totalBasePrice = 0, originalItems = [];
  const selectedVatRates = new Set();
  rows.forEach((row) => {
    const checkbox = row.querySelector(".select-item");
    if (checkbox && checkbox.checked) {
      const qty = parseFloat(row.querySelector(".item-qty").value) || 0;
      const price = parseFloat(row.querySelector(".item-price").value) || 0;
      const discount = parseFloat(row.querySelector(".item-discount").value) || 0;
      selectedVatRates.add(parseFloat(row.querySelector(".item-vat").value) || 0);
      totalBasePrice += qty * price * (1 - discount / 100);
      originalItems.push({
        code: row.querySelector(".item-code").value, desc: row.querySelector(".item-desc").value,
        qty: qty, unit: row.querySelector(".item-unit").value, price: price,
        discount: discount, vat: row.querySelector(".item-vat").value, total: row.querySelector(".item-total").textContent,
      });
      selectedRows.push(row);
    }
  });
  if (selectedRows.length < 2) { alert("Vyberte aspoň dve položky."); return; }
  if (selectedVatRates.size > 1) {
    alert("Položky s rôznymi sadzbami DPH nemožno spojiť do jedného riadka.");
    return;
  }
  const groupVatRate = [...selectedVatRates][0] || 0;
  selectedRows.forEach((row) => row.remove());
  const tr = document.createElement("tr");
  tr.classList.add("grouped-row");
  tr.dataset.originalItems = JSON.stringify(originalItems);
  tr.innerHTML = `
      <td><input type="checkbox" class="select-item" disabled></td>
      <td><input type="text" class="item-code" value="1" readonly></td>
      <td><input type="text" class="item-desc" value="Vypracovanie projektu PBS" readonly></td>
      <td><input type="number" class="item-qty" value="1" readonly></td>
      <td><input type="text" class="item-unit" value="ks" readonly></td>
      <td><input type="number" class="item-price" value="${totalBasePrice.toFixed(2)}" readonly></td>
      <td><input type="number" class="item-discount" value="0" readonly></td>
      <td class="vat-column"><select class="item-vat" disabled>${getVatRateOptions(groupVatRate)}</select></td>
      <td class="item-total" style="font-weight: bold;">${totalBasePrice.toFixed(2)} €</td>
      <td class="item-actions"><button class="btn btn-primary" type="button" title="Zobraziť skryté položky" onclick="toggleGroupedDetails(this)">+</button><button class="btn btn-secondary" type="button" style="background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button><button class="btn btn-primary" type="button" title="Rozbaliť na samostatné položky" onclick="ungroupRow(this); if(!currentSavedId) saveDraft();">↺</button></td>
  `;
  document.getElementById("itemsBody").appendChild(tr);
  document.getElementById("selectAll").checked = false;
  calculateTotals();
  if (!currentSavedId) saveDraft();
}

function parseOriginalGroupedItems(value) {
  let items = value;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (items && typeof items === "object" && !Array.isArray(items) && items["#text"] !== undefined) {
      items = items["#text"];
    }
    if (typeof items !== "string") break;
    try {
      items = JSON.parse(items);
    } catch {
      throw new Error("Údaje skrytých položiek nie sú platný JSON.");
    }
  }

  if (items && typeof items === "object" && !Array.isArray(items) && items.item !== undefined) {
    items = items.item;
  }
  if (!Array.isArray(items)) items = [items];
  if (items.length === 0 || items.some((item) => !item || typeof item !== "object")) {
    throw new Error("Skryté položky v doklade chýbajú.");
  }

  return items.map((item) => ({
    code: item.code || "",
    desc: String(item.desc ?? item.description ?? ""),
    qty: item.qty ?? item.quantity ?? 1,
    unit: item.unit || "ks",
    price: item.price ?? item.unitPrice ?? 0,
    discount: item.discount ?? 0,
    vat: item.vat ?? item.vatRate ?? 0,
    total: item.total ?? item.lineTotal ?? "0.00 €",
  }));
}

function toggleGroupedDetails(buttonElement) {
  const row = buttonElement.closest("tr");
  const currentDetails = row.querySelector(".grouped-item-details");
  if (currentDetails) {
    currentDetails.remove();
    buttonElement.textContent = "+";
    buttonElement.title = "Zobraziť skryté položky";
    return;
  }

  let originalItems;
  try {
    originalItems = parseOriginalGroupedItems(row.dataset.originalItems);
  } catch (error) {
    alert(error.message);
    return;
  }

  const details = document.createElement("div");
  details.className = "grouped-item-details";
  originalItems.forEach((item) => {
    const line = document.createElement("div");
    const discount = Number(item.discount) > 0 ? `, zľava ${item.discount}%` : "";
    line.textContent = `${item.code ? `${item.code} – ` : ""}${item.desc}: ${item.qty} ${item.unit} × ${item.price} €, DPH ${item.vat}%${discount} (${item.total})`;
    details.appendChild(line);
  });
  row.querySelector(".item-desc").closest("td").appendChild(details);
  buttonElement.textContent = "−";
  buttonElement.title = "Skryť položky";
}

function ungroupRow(buttonElement) {
  const row = buttonElement.closest("tr");
  let originalItems;
  try {
    originalItems = parseOriginalGroupedItems(row.dataset.originalItems);
  } catch (error) {
    alert(error.message);
    return;
  }

  let insertAfter = row;
  originalItems.forEach((item) => {
    const tr = document.createElement("tr");
    tr.classList.add("just-ungrouped");
    tr.innerHTML = `
          <td><input type="checkbox" class="select-item" checked></td> 
          <td><input type="text" class="item-code" value="${escapeHtml(item.code)}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
          <td><input type="text" class="item-desc" value="${escapeHtml(item.desc)}" oninput="handleItemSearch(this); if(!currentSavedId) saveDraft();" autocomplete="off"></td>
          <td><input type="number" value="${escapeHtml(item.qty)}" min="${docType === "DP" ? "0.01" : "1"}" step="${docType === "DP" ? "0.01" : "1"}" class="item-qty" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td><input type="text" value="${escapeHtml(item.unit)}" class="item-unit" onchange="if(!currentSavedId) saveDraft();"></td>
          <td><input type="number" value="${escapeHtml(item.price)}" step="0.01" min="0" class="item-price" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td><input type="number" value="${escapeHtml(item.discount)}" min="0" max="100" class="item-discount" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td class="vat-column"><select class="item-vat" onchange="calculateTotals(); if(!currentSavedId) saveDraft();">${getVatRateOptions(item.vat)}</select></td>
          <td class="item-total" style="font-weight: bold;">${escapeHtml(item.total)}</td>
          <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button></td>
      `;
    insertAfter.after(tr);
    insertAfter = tr;
  });
  row.remove();
  document.getElementById("selectAll").checked = false;
  calculateTotals();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}
function calculateTotals() {
  applyVatProfileToEditor();
  let subtotal = 0, vatTotal = 0, discountTotal = 0;
  const nonVatPayer = isEditorNonVatPayer();
  const isTaxDocument = docType === "DDP";
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const qty = parseFloat(row.querySelector(".item-qty").value) || 0;
    const price = parseFloat(row.querySelector(".item-price").value) || 0;
    const discount = parseFloat(row.querySelector(".item-discount").value) || 0;
    const vatRate = nonVatPayer ? 0 : parseFloat(row.querySelector(".item-vat").value) || 0;
    const rowDiscountValue = qty * price * (discount / 100);
    discountTotal += rowDiscountValue;
    const rowSub = qty * price * (1 - discount / 100);
    const rowVat = rowSub * (vatRate / 100);
    const itemTotal = isTaxDocument
      ? parseCurrencyAmount(row.querySelector(".item-total").textContent)
      : rowSub + rowVat;
    row.querySelector(".item-total").textContent = itemTotal.toFixed(2) + " €";
    subtotal += rowSub;
    vatTotal += isTaxDocument ? itemTotal - rowSub : rowVat;
  });
  document.getElementById("subtotal").textContent = subtotal.toFixed(2) + " €";
  document.getElementById("discountTotal").textContent = discountTotal.toFixed(2) + " €";
  document.getElementById("vatTotal").textContent = vatTotal.toFixed(2) + " €";
  const rawTotal = subtotal + vatTotal;
  const isAdvanceInvoice = docType === "ZP";
  const adjustmentAmount = isAdvanceInvoice ? advanceRequestedAmount : advancePaymentAmount;
  document.getElementById("subtotalLabel").textContent = docType === "DP"
    ? "Základ dobropisu:"
    : nonVatPayer
      ? "Medzisúčet:"
      : isAdvanceInvoice
      ? "Hodnota položiek (bez DPH):"
      : "Medzisúčet (bez DPH):";
  document.getElementById("advancePaymentLabel").textContent = isAdvanceInvoice
    ? "Záloha na úhradu:"
    : "Zaplatená záloha:";
  document.getElementById("grandTotalLabel").textContent = docType === "DP"
    ? "Suma dobropisu:"
    : isAdvanceInvoice ? "Suma na úhradu:" : "Celkom k úhrade:";

  if (adjustmentAmount > 0) {
    document.getElementById("advancePaymentRow").style.display = "table-row";
    document.getElementById("advancePaymentTotal").textContent = isAdvanceInvoice
      ? adjustmentAmount.toFixed(2) + " €"
      : "-" + adjustmentAmount.toFixed(2) + " €";
    document.getElementById("advancePaymentTotal").style.color = isAdvanceInvoice ? "#212529" : "#dc3545";
    const finalToPay = isAdvanceInvoice
      ? Math.min(rawTotal, adjustmentAmount)
      : Math.max(0, rawTotal - adjustmentAmount);
    document.getElementById("grandTotal").textContent = finalToPay.toFixed(2) + " €";
  } else {
    document.getElementById("advancePaymentRow").style.display = "none";
    document.getElementById("advancePaymentTotal").style.color = "#dc3545";
    document.getElementById("grandTotal").textContent = rawTotal.toFixed(2) + " €";
  }
}

function handleItemSearch(inputElement) {
  activeInputElement = inputElement;
  const query = inputElement.value.toLowerCase().trim();
  const dropdown = document.getElementById("itemDropdown");
  
  if (query.length < 1) { dropdown.style.display = "none"; return; }

    let matches = skladItems.filter((item) => {
    const code = String(item["Kód"] || "").toLowerCase();
    const name = String(item["Názov *"] || item["Názov"] || "").toLowerCase();
    return code.includes(query) || name.includes(query);
  });

  // NOVÉ: Zoradenie výsledkov priamo pred vykreslením
  matches.sort((a, b) => {
      const codeA = String(a["Kód"] || "").trim();
      const codeB = String(b["Kód"] || "").trim();
      
      // Extrahujeme čísla (ak sú kódy čisté čísla, zoradí ich to 1, 2, 10, 11...)
      const numA = parseInt(codeA, 10);
      const numB = parseInt(codeB, 10);
      
      // Ak sú obe čísla, zoradíme ich numericky
      if (!isNaN(numA) && !isNaN(numB)) {
          return numA - numB;
      }
      // Ak nie sú čísla, zoradíme abecedne
      return codeA.localeCompare(codeB);
  });

  if (matches.length === 0) { dropdown.style.display = "none"; return; }

  dropdown.innerHTML = "";
  matches.forEach((item) => {
    const div = document.createElement("div");
    div.className = "item-dropdown-item";
    const code = item["Kód"] || "";
    const name = item["Názov *"] || item["Názov"] || "";
        let numericPrice = 0;
    // Čítame z nového JSON formátu
    if (item["Ceny"] && item["Ceny"]["EUR"]) {
        numericPrice = parseFloat(item["Ceny"]["EUR"].price) || 0;
    } else {
        // Fallback pre staré položky
        let price = item["Cena bez DPH *"] || 0;
        if (typeof price === "string") price = price.replace(",", ".");
        numericPrice = parseFloat(price) || 0;
    }
    const formattedPrice = numericPrice.toFixed(2) + " €";

    div.innerHTML = `
      <div class="item-dropdown-left">
        <span class="item-dropdown-code">${code}</span> ${name}
      </div>
      <div class="item-dropdown-price">${formattedPrice}</div>
    `;

    div.onmousedown = (e) => { e.preventDefault(); selectItemFromDropdown(item); };
    dropdown.appendChild(div);
  });

  const rect = inputElement.getBoundingClientRect();
  dropdown.style.left = `${rect.left + window.scrollX}px`;
  dropdown.style.top = `${rect.bottom + window.scrollY}px`;
  dropdown.style.width = `${Math.max(rect.width, 450)}px`;
  dropdown.style.display = "block";
}

function selectItemFromDropdown(item) {
  const dropdown = document.getElementById("itemDropdown");
  dropdown.style.display = "none";
  if (!activeInputElement) return;
  const row = activeInputElement.closest("tr");
  activeInputElement.value = item["Názov *"] || item["Názov"] || "";
  row.querySelector(".item-code").value = item["Kód"] || "";
  row.querySelector(".item-unit").value = item["Merná jednotka"] || "ks";
  
  let cena = 0;
  let vat = 0;
  
  // Čítame z nového JSON formátu
  if (item["Ceny"] && item["Ceny"]["EUR"]) {
      cena = parseFloat(item["Ceny"]["EUR"].price) || 0;
      vat = parseFloat(item["Ceny"]["EUR"].vatRate) || 0;
  } else {
      // Fallback pre staré položky
      let rawCena = item["Cena bez DPH *"] || 0;
      if (typeof rawCena === "string") rawCena = rawCena.replace(",", ".");
      cena = parseFloat(rawCena) || 0;
      vat = parseFloat(item["DPH %"]) || 0;
  }

  row.querySelector(".item-price").value = cena;
  row.querySelector(".item-vat").value = isEditorNonVatPayer() ? 0 : vat;
  
  applyVatProfileToEditor();
  calculateTotals();
  if (!currentSavedId) saveDraft();
}

function openModal(modalId) {
  document.getElementById(modalId).style.display = "block";
  if (modalId === "clientModal") {
    document.getElementById("clientSearch").value = "";
    const cb = document.getElementById("searchAllClients");
    if (cb) cb.checked = false;
    filterList("client");
  }
  if (modalId === "companyModal") {
    document.getElementById("companySearch").value = "";
    filterList("company");
  }
}
function closeModal(modalId) { document.getElementById(modalId).style.display = "none"; }

function updateDocumentReferenceFields() {
  const showJobName = docType === "CP";
  const showPbsReportNumber = ["ZP", "PP", "VF"].includes(docType);
  const row = document.getElementById("documentReferenceRow");
  const jobNameGroup = document.getElementById("jobNameGroup");
  const pbsReportNumberGroup = document.getElementById("pbsReportNumberGroup");
  if (!row || !jobNameGroup || !pbsReportNumberGroup) return;

  jobNameGroup.style.display = showJobName ? "" : "none";
  pbsReportNumberGroup.style.display = showPbsReportNumber ? "" : "none";
  row.style.display = showJobName || showPbsReportNumber ? "flex" : "none";
}

function preparePrint(doPrint = true) {
  document.getElementById("printDocumentBtn")?.classList.remove("next-step-attention");
  let docTitle = "Cenová ponuka:";
  if (docType === "PP" || docType === "VF") docTitle = "Faktúra:";
  if (docType === "ZP") docTitle = "Zálohová faktúra:";
  if (docType === "DP") docTitle = "Dobropis:";
  if (docType === "DDP") docTitle = "Daňový doklad k prijatej platbe:";
  document.getElementById("p-doc-type-title").textContent = docTitle;
  document.getElementById("p-doc-number").textContent = getDisplayId(currentSavedId);
  const creditNoteReference = document.getElementById("p-credit-note-reference");
  if (creditNoteReference) {
    creditNoteReference.style.display = docType === "DP" ? "block" : "none";
    document.getElementById("p-credit-note-original").textContent = docType === "DP"
      ? getDisplayId(window.currentCreditNoteReference)
      : "";
  }

  const dateFormat = appSettings.dateFormat || "DD.MM.YYYY";
  const rawIssueDate = document.getElementById("issueDate").value;
  const rawDeliveryDate = document.getElementById("deliveryDate").value;
  const rawValidDate = document.getElementById("validUntil").value;

  document.getElementById("p-date-issue-2").textContent = formatDate(rawIssueDate, dateFormat);
  document.getElementById("p-date-valid-2").textContent = formatDate(rawValidDate, dateFormat);
  document.getElementById("p-delivery-date").textContent = formatDate(rawDeliveryDate, dateFormat);
  document.getElementById("p-delivery-label").textContent = docType === "DDP" ? "Dátum prijatia platby:" : "Dátum dodania:";
  document.getElementById("p-validity-label").textContent = docType === "DDP" ? "Zálohová faktúra:" : "Dátum splatnosti:";
  document.getElementById("p-payment-method-label").textContent = docType === "DDP" ? "Stav platby:" : "Spôsob platby:";
  if (docType === "DDP") {
    document.getElementById("p-date-valid-2").textContent = window.currentAdvanceInvoiceNumber || "";
    document.getElementById("p-payment-method-2").textContent = "Prijatá";
  }
  document.getElementById("p-date-issue-cp").textContent = formatDate(rawIssueDate, dateFormat);
  document.getElementById("p-date-valid-cp").textContent = formatDate(rawValidDate, dateFormat);

  const cId = document.getElementById("companySelect").value;
  let company = (String(currentCompanySnapshot?.id) === String(cId) ? currentCompanySnapshot : null)
    || allCompanies.find((c) => String(c.id) === String(cId));

  let filePrefix = "Dokument";
  if (docType === "CP") filePrefix = "Cenova_ponuka";
  else if (docType === "ZP") filePrefix = "Zalohova_faktura";
  else if (docType === "PP" || docType === "VF") filePrefix = "Faktura";
  else if (docType === "DP") filePrefix = "Dobropis";
  else if (docType === "DDP") filePrefix = "Danovy_doklad_k_prijatej_platbe";

  let docNumStr = getDisplayId(currentSavedId) || "Koncept";
  let compNameClean = company ? company.name.replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_") : "Firma";
  if (compNameClean.endsWith("_")) compNameClean = compNameClean.slice(0, -1);
  document.title = `${filePrefix}_${docNumStr}_${compNameClean}`;

  if (company) {
    const cSet = (appSettings.perCompany && appSettings.perCompany[company.id]) ? appSettings.perCompany[company.id] : appSettings;
    document.getElementById("p-company-name").textContent = company.name || "";
    document.getElementById("p-company-address").textContent = company.address || "";
    document.getElementById("p-company-city").textContent = (company.zip ? company.zip + " " : "") + (company.city || "") + " " + (company.country || "");
    document.getElementById("p-company-ico").textContent = company.ico || "-";
    document.getElementById("p-company-dic").textContent = company.dic || "-";

    const icDphValue = company.icDph ? company.icDph.trim() : "";
    if (icDphValue && icDphValue !== "-") {
      document.getElementById("p-company-icdph-label").style.display = "inline-block";
      document.getElementById("p-company-icdph-label").textContent = "IČ DPH:";
      document.getElementById("p-company-icdph").textContent = company.icDph;
    } else {
      document.getElementById("p-company-icdph-label").style.display = "none";
      document.getElementById("p-company-icdph").textContent = "";
    }

    const vatStatusNote = getEditorVatStatusNote(company);
    document.getElementById("p-company-dph-note").textContent = isLegacyVatStatusNote(company.dphNote)
      ? vatStatusNote
      : company.dphNote || vatStatusNote;
    document.getElementById("p-company-register-note").textContent = company.registerNote || "";
    document.getElementById("p-company-dph-note-bottom").textContent = isLegacyVatStatusNote(company.dphNoteBottom)
      ? ""
      : company.dphNoteBottom || "";
    document.getElementById("p-bank-connection").textContent = company.bankConnection || "";
    document.getElementById("p-iban").textContent = company.iban || "";

    const companyContact = getDocumentCompanySnapshot(company);

    document.getElementById("p-contact-person").textContent = companyContact.contactPerson;
    document.getElementById("p-contact-phone").textContent = companyContact.contactPhone;
    document.getElementById("p-contact-email").textContent = companyContact.contactEmail;

    let paymentMethod = docType === "CP" ? (cSet.cpPaymentMethod || "Prevodom") : (cSet.faPaymentMethod || "Prevodom");
    document.getElementById("p-payment-method-cp").textContent = paymentMethod;
    if (docType !== "DDP") document.getElementById("p-payment-method-2").textContent = paymentMethod;

    const printLogo = document.getElementById("p-logo");
    let useUserLogo = false; let userLogoData = "";
    if (currentUserSession && !currentUserSession.isAdmin) {
        const uKey = currentUserSession.key;
        const userSettings = appSettings.users ? appSettings.users[uKey] : null;
        if (userSettings && userSettings.useCustomLogo && userSettings.customLogoBase64) { useUserLogo = true; userLogoData = userSettings.customLogoBase64; }
    }

    if (useUserLogo) { printLogo.src = userLogoData; printLogo.style.display = "block"; }
    else if (company.logoBase64) { printLogo.src = company.logoBase64; printLogo.style.display = "block"; }
    else { printLogo.style.display = "none"; }
  }

  if (docType === "CP") {
    document.getElementById("cp-dates-block").style.display = "block";
    document.getElementById("invoice-final-recipient-block").style.display = "none";
    document.getElementById("invoice-bank-block").style.display = "none";
    const cSet = (appSettings.perCompany && appSettings.perCompany[cId]) ? appSettings.perCompany[cId] : {};
    document.getElementById("p-invoice-footer").textContent = "";
    document.getElementById("p-custom-text").textContent = cSet.customText || customTextGlobal || "Cena môže byť upravená podľa skutočne vykonaných prác alebo zmeny rozsahu.\nPonuka vychádza z podkladov poskytnutých zákazníkom.";
  } else {
    document.getElementById("cp-dates-block").style.display = "none";
    const showFinal = document.getElementById("showFinalRecipient").checked;
    if (showFinal) document.getElementById("invoice-final-recipient-block").style.display = "block";
    else document.getElementById("invoice-final-recipient-block").style.display = "none";
    document.getElementById("invoice-bank-block").style.display = "block";
    const cSet = (appSettings.perCompany && appSettings.perCompany[cId]) ? appSettings.perCompany[cId] : {};
    document.getElementById("p-invoice-footer").textContent = docType === "DDP" || docType === "DP"
      ? ""
      : cSet.invoiceFooterText || "Faktúra slúži zároveň ako dodací list";
    document.getElementById("p-custom-text").textContent = "";
    let vs = currentSavedId ? getDisplayId(currentSavedId).replace(/[^0-9]/g, "") : "0";
    document.getElementById("p-vs").textContent = vs;
    document.getElementById("p-ks").textContent = cSet.constantSymbol || "0008";
    if (docType === "DDP") {
      document.getElementById("p-vs").textContent = window.currentAdvanceVariableSymbol
        || String(window.currentAdvanceInvoiceNumber || "").replace(/\D/g, "");
    }
  }

  const clId = document.getElementById("clientSelect").value;
  let client = currentClientSnapshot || allClients.find((c) => String(c.id) === String(clId));
  if (client) {
    document.getElementById("p-client-name").textContent = client.name || "";
    document.getElementById("p-client-address").textContent = client.address || "";
    document.getElementById("p-client-city").textContent = (client.zip ? client.zip + " " : "") + (client.city || "");
    document.getElementById("p-client-ico").textContent = client.ico || "-";
    document.getElementById("p-client-dic").textContent = client.dic || "-";
    document.getElementById("p-client-icdph").textContent = client.icDph || "-";
    document.getElementById("p-final-recipient-name").innerHTML = client.finalName || "&nbsp;";
    document.getElementById("p-final-recipient-address").innerHTML = client.finalAddress || "&nbsp;";
    document.getElementById("p-final-recipient-city").innerHTML = client.finalCity || "&nbsp;";
    document.getElementById("p-final-recipient-zip").innerHTML = client.finalZip || "&nbsp;";
  }

  const printBody = document.getElementById("printItemsBody");
  printBody.innerHTML = "";
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const code = row.querySelector(".item-code").value;
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    const qty = row.querySelector(".item-qty").value;
    const unit = row.querySelector(".item-unit").value;
    const rawPrice = parseFloat(row.querySelector(".item-price").value) || 0;
    const price = (docType === "DP" ? -Math.abs(rawPrice) : rawPrice).toFixed(2);
    const discount = row.querySelector(".item-discount").value;
    const vat = row.querySelector(".item-vat").value;
    const rawTotal = parseCurrencyAmount(row.querySelector(".item-total").textContent);
    const totalStr = `${(docType === "DP" ? -Math.abs(rawTotal) : rawTotal).toFixed(2)} €`;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="text-align: center;">${code}</td><td>${desc}</td><td style="text-align: center;">${qty}</td>
      <td style="text-align: center;">${unit}</td><td style="text-align: right;">${price} €</td>
      <td style="text-align: center;">${discount}%</td><td class="vat-print-column" style="text-align: center;">${vat}%</td><td style="text-align: right;">${totalStr}</td>
    `;
    printBody.appendChild(tr);
  });
  applyVatProfileToEditor();

  const subtotalValue = parseCurrencyAmount(document.getElementById("subtotal").textContent);
  const vatValue = parseCurrencyAmount(document.getElementById("vatTotal").textContent);
  document.getElementById("p-subtotal").textContent = `${(docType === "DP" ? -Math.abs(subtotalValue) : subtotalValue).toFixed(2)} €`;
  document.getElementById("p-vat").textContent = `${(docType === "DP" ? -Math.abs(vatValue) : vatValue).toFixed(2)} €`;
  document.getElementById("p-discount").textContent = document.getElementById("discountTotal").textContent;
  const isAdvanceInvoice = docType === "ZP";
  document.getElementById("p-subtotal-label").textContent = isAdvanceInvoice
    ? "Hodnota položiek"
    : docType === "DDP" ? "Základ dane" : "Spolu";
  if (docType === "DP") document.getElementById("p-subtotal-label").textContent = "Základ dobropisu";
  document.getElementById("p-grandtotal-label").textContent = isAdvanceInvoice
    ? "SUMA NA ÚHRADU"
    : docType === "DDP" ? "SUMA PRIJATEJ PLATBY"
      : docType === "DP" ? "SUMA DOBROPISU"
        : "CELKOVÁ SUMA s DPH";
  if (docType !== "ZP" && docType !== "DDP" && isEditorNonVatPayer(company)) {
    document.getElementById("p-grandtotal-label").textContent = docType === "DP"
      ? "SUMA DOBROPISU"
      : "CELKOVÁ SUMA";
  }

  const advanceRow = document.getElementById("p-advance-row");
  const adjustmentAmount = isAdvanceInvoice ? advanceRequestedAmount : advancePaymentAmount;
  if (adjustmentAmount > 0) {
    advanceRow.style.display = "flex";
    document.getElementById("p-advance-label").textContent = isAdvanceInvoice
      ? "Záloha na úhradu:"
      : "Zaplatená záloha:";
    document.getElementById("p-advance-amount").textContent = isAdvanceInvoice
      ? adjustmentAmount.toFixed(2) + " €"
      : "-" + adjustmentAmount.toFixed(2) + " €";
    document.getElementById("p-advance-amount").style.color = isAdvanceInvoice ? "#212529" : "#dc3545";
  } else {
    advanceRow.style.display = "none";
  }
  const grandTotalValue = parseCurrencyAmount(document.getElementById("grandTotal").textContent);
  document.getElementById("p-grandtotal").textContent = `${(docType === "DP" ? -Math.abs(grandTotalValue) : grandTotalValue).toFixed(2)} €`;

  const printLogo = document.getElementById("p-logo");
  const triggerPrint = () => {
    const markReady = () => {
      window.isPdfReady = true;
      if (doPrint) setTimeout(() => window.print(), 100);
    };
    if (window.paymentQrPromise) window.paymentQrPromise.then(markReady);
    else markReady();
  };
  if (printLogo.src && printLogo.style.display !== "none") {
    if (printLogo.complete) triggerPrint();
    else { printLogo.onload = triggerPrint; printLogo.onerror = triggerPrint; }
  } else { triggerPrint(); }
}


async function pushToFakturuj() {
  if (!currentSavedId) { alert("Najprv musíte dokument uložiť."); return; }
  if (docType === "DP" && window.isDocumentAlreadySent) {
    alert("Dobropis už bol vytvorený vo Fakturuj.si. Ďalšie synchronizovanie by mohlo vytvoriť duplicitný doklad.");
    return;
  }
  if (docType === "CP" && window.isRemoteQuotationStateLocked) {
    alert("Cenová ponuka je schválená alebo už fakturovaná. Jej obsah ani zmeny už nemožno odoslať.");
    return;
  }

  const isUpdatingQuotation = docType === "CP"
    && window.isDocumentAlreadySent
    && window.remoteChangesPending;
  const isUpdatingAdvanceInvoice = docType === "ZP"
    && window.isDocumentAlreadySent
    && window.remoteChangesPending;
  if (docType === "CP" && window.isDocumentAlreadySent && !isUpdatingQuotation) {
    alert("Cenová ponuka je už synchronizovaná. Najprv ju upravte a uložte.");
    return;
  }
  if (docType === "ZP" && window.isDocumentAlreadySent && !isUpdatingAdvanceInvoice) {
    alert("Zálohová faktúra už bola odoslaná. Aktualizovať ju môže Administrátor po jej vrátení do stavu „Vytvorená“.");
    return;
  }
  if (window.isDocumentAlreadySent && docType === "DDP") {
    alert("Platba k tomuto daňovému dokladu už bola zaregistrovaná vo Fakturuj.si.");
    return;
  }
  if (isUpdatingAdvanceInvoice) {
    const isAdmin = Number(sessionStorage.getItem("adminUnlockedUntil")) > Date.now()
      || (currentUserSession && currentUserSession.isAdmin);
    if (!isAdmin) {
      alert("Aktualizovať zálohovú faktúru môže iba Administrátor.");
      return;
    }
    if (!confirm("Aktualizovať existujúcu zálohovú faktúru vo Fakturuj.si? Pôvodné číslo dokladu zostane zachované.")) {
      return;
    }
  }
  if (window.isDocumentAlreadySent && docType !== "CP" && docType !== "DDP" && docType !== "ZP") {
      const isAdmin = Number(sessionStorage.getItem("adminUnlockedUntil")) > Date.now()
        || (currentUserSession && currentUserSession.isAdmin);
      if (!isAdmin) {
          alert("Tento dokument už bol odoslaný do Fakturuj.si. Iba administrátor ho môže odoslať znova.");
          return;
      } else {
          if (!confirm("POZOR: Tento dokument už raz bol odoslaný do Fakturuj.si.\nNaozaj ho chcete odoslať znova?")) return;
      }
  }
  const btn = document.getElementById("pushToFakturujBtn");
  const originalText = btn.innerHTML;
  btn.innerHTML = "Odosielam..."; btn.disabled = true;

  try {
    // Posielame bez e-mailu, len čisté dáta
    const res = await fetch(`/api/push-to-fakturuj/${encodeURIComponent(currentSavedId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sendToCustomer: false,
      }),
    });
    const data = await res.json();
    if (data.success) {
        alert(data.message || "Dokument bol úspešne odoslaný do Fakturuj.si!");
        const url = new URL(window.location.href);
        if (!window.currentDocumentEmailSentAt) url.searchParams.set("nextStep", "send");
        window.location.assign(url.toString());
    } else {
        alert("Chyba: " + data.error);
    }
  } catch (err) { alert("Chyba pri komunikácii so serverom."); }
  finally { btn.innerHTML = originalText; btn.disabled = false; }
}

function renderDocumentWorkflow(documentData = window.currentDocumentWorkflow) {
    if (!documentData || !window.fakturujWorkflow) return;
    const workflow = window.fakturujWorkflow.getDocumentWorkflow(documentData, appSettings);
    const statusLabels = {
        done: "Hotovo",
        pending: "Čaká na krok",
        waiting: "Čaká na udalosť",
        held: "Pozdržané",
        blocked: "Zablokované",
        "not-required": "Nevyžaduje sa",
        unknown: "Overiť",
        sent: "Odoslané",
        delivered: "Doručené",
        failed: "Chyba",
    };
    const renderSteps = (list) => {
        if (!list) return;
        list.replaceChildren(...workflow.steps.map((step) => {
            const item = document.createElement("li");
            const heading = document.createElement("strong");
            heading.textContent = `${step.label}: ${statusLabels[step.status] || step.status}. `;
            item.append(heading, document.createTextNode(step.detail));
            return item;
        }));
    };

    const pageStatus = document.getElementById("documentWorkflowStatus");
    const pageNext = document.getElementById("documentWorkflowNextAction");
    if (pageStatus && pageNext) {
        pageStatus.hidden = false;
        pageNext.textContent = `Nasleduje: ${workflow.nextAction}`;
        renderSteps(document.getElementById("documentWorkflowSummarySteps"));
    }

    const modalNext = document.getElementById("dispatchWorkflowNextAction");
    if (modalNext) {
        modalNext.textContent = `Nasleduje: ${workflow.nextAction}`;
        renderSteps(document.getElementById("dispatchWorkflowSteps"));
    }

    const companyId = String(documentData.companyId || document.getElementById("companySelect")?.value || "");
    const companySettings = appSettings.perCompany?.[companyId] || {};
    const hasSmtpConfig = Boolean(
        (companySettings.smtpHost && companySettings.smtpUser && companySettings.smtpPass)
        || (companySettings.accountantSmtpHost
          && companySettings.accountantSmtpUser
          && companySettings.accountantSmtpPass),
    );
    const sendButton = document.getElementById("sendEmailConfirmBtn");
    if (sendButton) sendButton.disabled = workflow.emailBlockedUntilSync || !hasSmtpConfig;
    const manualButton = document.getElementById("manualCustomerSendBtn");
    if (manualButton) manualButton.disabled = workflow.emailBlockedUntilSync;
    const emailHelp = document.getElementById("dispatchEmailBlockedHelp");
    if (emailHelp) {
        emailHelp.style.display = workflow.emailBlockedUntilSync || !hasSmtpConfig ? "block" : "none";
        emailHelp.textContent = workflow.emailBlockedUntilSync
            ? "Najskôr synchronizujte doklad cez tlačidlo nižšie. E-mail sa sprístupní po potvrdení Fakturuj.si."
            : !hasSmtpConfig
              ? "SMTP nie je nakonfigurované. Doklad môžete odoslať iným spôsobom a odoslanie tu zaznamenať."
              : "";
    }

    const syncButton = document.getElementById("pushToFakturujBtn");
    const syncStep = workflow.steps.find((step) => step.id === "fakturuj");
    const hasPendingRemoteChanges = documentData.remoteChangesPending === true
        || documentData.remoteChangesPending === "true";
    if (syncButton && (workflow.docType === "DP"
        || syncStep?.status === "not-required"
        || (syncStep?.status === "done" && !hasPendingRemoteChanges))) {
        syncButton.style.display = "none";
    } else if (syncButton && syncStep?.status === "blocked") {
        syncButton.disabled = true;
        syncButton.title = syncStep.detail;
    }
}

function openEmailModal() {
    const companyId = document.getElementById("companySelect").value;
    const clientId = document.getElementById("clientSelect").value;
    const client = allClients.find(c => String(c.id) === String(clientId));

    window.xmlRetryMode = false;
    document.getElementById("manualCustomerSendBtn").style.display = "inline-block";
    document.getElementById("manualCustomerSendHelp").style.display = "block";
    document.getElementById("emailModalTitle").textContent = `Odoslať ${docType === "CP" ? "cenovú ponuku" : "doklad"} zákazníkovi`;
    document.getElementById("sendEmailConfirmBtn").textContent = "Odoslať e-mail zákazníkovi";
    document.getElementById("attachPdf").disabled = false;
    document.getElementById("attachXml").disabled = false;
    document.querySelector('label[for="attachPdf"]').textContent = "PDF (z aplikácie)";
    document.getElementById("emailCustomAttachments").disabled = false;
    const companySettings = appSettings.perCompany?.[String(companyId)] || {};
    const hasAccountantSmtp = Boolean(
      companySettings.accountantSmtpHost
      && companySettings.accountantSmtpUser
      && companySettings.accountantSmtpPass,
    );
    document.getElementById("accountantSenderRow").style.display = hasAccountantSmtp
      ? "block"
      : "none";
    document.getElementById("sendFromAccountant").checked = false;
    document.getElementById("emailTo").value = client
      ? client.email || ""
      : currentClientSnapshot?.email || "";
    
    // Predvyplnenie textu
    document.getElementById("emailSubject").value = `Dokument ${getDisplayId(currentSavedId)}`;
    document.getElementById("emailBody").value = `Dobrý deň,\n\nv prílohe Vám zasielame dokument ${getDisplayId(currentSavedId)}.\n\nS pozdravom,\nVertis, s.r.o.`;
    
    const usesFakturujApi = companyUsesFakturujApi(document.getElementById("companySelect").value);
    const hasXmlAttachment = docType === "DDP"
      || (docType !== "CP" && usesFakturujApi && Boolean(window.currentDocumentRemoteId));
    const requireInvoiceAttachments = ["PP", "VF", "DP"].includes(docType)
      && usesFakturujApi
      && Boolean(window.currentDocumentRemoteId);
    document.getElementById("attachXml").checked = hasXmlAttachment;
    document.getElementById("emailXmlAttachmentRow").style.display = hasXmlAttachment ? "flex" : "none";
    document.getElementById("emailXmlAttachmentHelp").style.display = hasXmlAttachment ? "block" : "none";
    document.querySelector('label[for="attachXml"]').textContent = docType === "DDP"
      ? "UBL XML (lokálny daňový doklad)"
      : requireInvoiceAttachments
        ? "XML z Fakturuj.si (povinná príloha)"
        : "UBL/XML z Fakturuj.si (príloha e-mailu)";
    document.getElementById("emailXmlAttachmentHelp").textContent = docType === "DDP"
      ? "XML sa generuje lokálne; odoslanie e-faktúry cez Peppol tým nie je potvrdené."
      : requireInvoiceAttachments
        ? "Pred Peppol odoslaním sa prikladá ISDOC XML; samotné Peppol UBL sa doručuje cez sieť až po úspešnom e-maile."
        : "XML z Fakturuj.si sa prikladá k e-mailu zákazníkovi.";
    if (requireInvoiceAttachments) {
        document.getElementById("attachPdf").checked = true;
        document.getElementById("attachPdf").disabled = true;
        document.getElementById("attachXml").disabled = true;
        document.querySelector('label[for="attachPdf"]').textContent = "PDF z aplikácie (povinná príloha)";
    }

    // Zobrazenie základných príloh
    document.getElementById("emailAttachments").innerHTML = `<li>PDF (${getDisplayId(currentSavedId)}.pdf)</li>${hasXmlAttachment ? "<li>UBL XML</li>" : ""}`;
    
    // Reset custom inputu
    document.getElementById("emailCustomAttachments").value = "";

    renderDocumentWorkflow();
    document.getElementById("emailModal").style.display = "block";
}

function openXmlRetryModal() {
    openEmailModal();
    window.xmlRetryMode = true;
    document.getElementById("manualCustomerSendBtn").style.display = "none";
    document.getElementById("manualCustomerSendHelp").style.display = "none";
    document.getElementById("emailTo").value = window.currentXmlDeliveryRecipient
      || document.getElementById("emailTo").value;
    document.getElementById("emailSubject").value = `Doposlanie XML – ${getDisplayId(currentSavedId)}`;
    document.getElementById("emailBody").value = `Dobrý deň,\n\nv prílohe Vám doposielame XML súbor k dokumentu ${getDisplayId(currentSavedId)}.\n\nS pozdravom,\nVertis, s.r.o.`;
    document.getElementById("emailModalTitle").textContent = "Doposlať chýbajúce XML zákazníkovi";
    document.getElementById("attachPdf").checked = false;
    document.getElementById("attachPdf").disabled = true;
    document.getElementById("attachXml").checked = true;
    document.getElementById("attachXml").disabled = true;
    document.getElementById("emailCustomAttachments").value = "";
    document.getElementById("emailCustomAttachments").disabled = true;
    document.getElementById("emailAttachments").innerHTML = "<li>Chýbajúce XML z Fakturuj.si</li>";
    document.getElementById("sendEmailConfirmBtn").textContent = "Odoslať chýbajúce XML";
    renderDocumentWorkflow();
}

// NOVÉ: Funkcia na spracovanie vlastných príloh
function handleCustomAttachments(input) {
    const fileList = input.files;
    const ul = document.getElementById("emailAttachments");
    
    // Najprv odstránime predchádzajúce custom prílohy (necháme len PDF a XML)
    const items = ul.querySelectorAll('li');
    items.forEach((li, index) => {
        if (index >= 2) li.remove();
    });

    // Pridáme nové
    for (let i = 0; i < fileList.length; i++) {
        const li = document.createElement("li");
        li.textContent = fileList[i].name;
        li.style.color = "#0056b3"; // Zvýrazníme
        ul.appendChild(li);
    }
}

// NOVÉ: Funkcia pre odoslanie
async function sendEmailFromModal() {
    const btn = document.getElementById("sendEmailConfirmBtn");
    const emailInput = document.getElementById("emailTo");
    if (!emailInput.reportValidity()) return;

    btn.innerHTML = "Odosielam..."; btn.disabled = true;

    const to = emailInput.value;
    const subject = document.getElementById("emailSubject").value;
    const body = document.getElementById("emailBody").value;
    const customFiles = document.getElementById("emailCustomAttachments").files;
    const includePdf = document.getElementById("attachPdf").checked;
    const includeXml = document.getElementById("attachXml").checked;

    const formData = new FormData();
    formData.append("to", to);
    formData.append("subject", subject);
    formData.append("body", body);
    formData.append("includePdf", includePdf);
    formData.append("includeXml", includeXml);
    formData.append("sendFromAccountant", document.getElementById("sendFromAccountant").checked);
    if (window.xmlRetryMode) formData.append("xmlRetry", "true");
    for (let i = 0; i < customFiles.length; i++) {
        formData.append("attachments", customFiles[i]);
    }

    try {
        const res = await fetch(`/api/send-email/${encodeURIComponent(currentSavedId)}`, {
            method: "POST",
            body: formData
        });
        const data = await res.json();
        
        if (data.success) {
            alert([
                "E-mail bol úspešne odoslaný.",
                ...(Array.isArray(data.warnings) ? data.warnings : []),
            ].join("\n\n"));
            document.getElementById("emailModal").style.display = "none";
            document.getElementById("sendEmailBtn").classList.remove("next-step-attention");
            window.currentDocumentEmailSentAt = true;
            if (window.currentDocumentWorkflow) {
                window.currentDocumentWorkflow.emailSentAt = new Date().toISOString();
                window.currentDocumentWorkflow.customerDeliveryMethod = "email";
                if (data.peppolStatus) window.currentDocumentWorkflow.peppolStatus = data.peppolStatus;
                if (data.peppolFsReportState) {
                    window.currentDocumentWorkflow.peppolFsReportState = data.peppolFsReportState;
                }
                if (data.peppolFsReportReason) {
                    window.currentDocumentWorkflow.peppolFsReportReason = data.peppolFsReportReason;
                }
                if (data.peppolStatusReason) {
                    window.currentDocumentWorkflow.peppolStatusReason = data.peppolStatusReason;
                }
            }
            if (data.xmlDeliveryStatus) {
                window.currentDocumentXmlDeliveryStatus = data.xmlDeliveryStatus;
                window.currentXmlDeliveryRecipient = to;
            }
            const statusSelect = docType === "CP"
              ? document.getElementById("remoteStatusSelect")
              : ["ZP", "PP", "VF"].includes(docType)
                ? document.getElementById("invoiceStatusSelect")
                : null;
            const canMarkSentAfterEmail = docType !== "CP" || Boolean(window.currentDocumentRemoteId);
            if (statusSelect && canMarkSentAfterEmail) {
                const currentRemoteState = statusSelect.dataset.currentState || statusSelect.value;
                if (currentRemoteState === "CREATED" && statusSelect.value === currentRemoteState) {
                    statusSelect.value = "SENT";
                    statusSelect.dataset.currentState = "SENT";
                    statusSelect.className = "status-select status-SENT";
                    const saveStatusButton = document.getElementById("saveInvoiceStatusBtn");
                    if (saveStatusButton) {
                        saveStatusButton.style.display = "none";
                        saveStatusButton.disabled = true;
                        saveStatusButton.classList.remove("next-step-attention");
                    }
                }
            }
            if (docType === "CP") updateCpStatusVisuals();
            const retryXmlEmailBtn = document.getElementById("retryXmlEmailBtn");
            if (retryXmlEmailBtn) {
                retryXmlEmailBtn.style.display = docType === "PP"
                  && window.currentDocumentXmlDeliveryStatus === "pending"
                  ? "inline-block"
                  : "none";
            }
            highlightNextDocumentStep({
                remoteId: window.currentDocumentRemoteId,
                emailSentAt: window.currentDocumentEmailSentAt,
                xmlDeliveryStatus: window.currentDocumentXmlDeliveryStatus,
            }, docType, companyUsesFakturujApi(document.getElementById("companySelect").value));
            renderDocumentWorkflow();
        } else {
            alert("Chyba pri odosielaní e-mailu: " + data.error);
        }
    } catch (err) {
        alert("Chyba pri komunikácii so serverom.");
    } finally {
        btn.innerHTML = "Odoslať e-mail zákazníkovi";
        renderDocumentWorkflow();
    }
}

async function markCustomerSentManually() {
    if (!currentSavedId) {
        alert("Najprv uložte dokument.");
        return;
    }
    if (window.fakturujWorkflow.getDocumentWorkflow(window.currentDocumentWorkflow, appSettings).emailBlockedUntilSync) {
        alert("Najskôr synchronizujte doklad s Fakturuj.si.");
        return;
    }
    if (!confirm("Označiť dokument ako odoslaný zákazníkovi iným spôsobom? Túto voľbu použite až po jeho manuálnom odoslaní.")) {
        return;
    }

    const button = document.getElementById("manualCustomerSendBtn");
    button.disabled = true;
    try {
        const response = await fetch(
            `/api/documents/${encodeURIComponent(currentSavedId)}/mark-sent-to-customer`,
            { method: "POST" },
        );
        const data = await response.json();
        if (!response.ok || !data.success) {
            throw new Error(data.error || "Stav dokladu sa nepodarilo zmeniť.");
        }

        document.getElementById("emailModal").style.display = "none";
        alert("Doklad je označený ako odoslaný zákazníkovi. E-mail sa neodoslal a stav vo Fakturuj.si ani na Finančnej správe sa nezmenil.");
        window.location.reload();
    } catch (error) {
        alert(`Stav dokladu sa nepodarilo zmeniť: ${error.message}`);
    } finally {
        button.disabled = false;
    }
}

function recordAdvancePaymentFromEditor() {
    if (!currentSavedId) {
        alert("Najprv uložte dokument.");
        return;
    }
    if (docType !== "ZP") {
        alert("Lokálne platby možno evidovať iba pri zálohovej faktúre.");
        return;
    }
    window.openAdvancePaymentDialog(
        currentSavedId,
        window.currentZpRemainingAmount,
        null,
        () => window.location.reload(),
    );
}
function updateCpStatusVisuals() {
    const select = document.getElementById("remoteStatusSelect");
    const warning = document.getElementById("cpStatusWarning");
    const sendCustomerWarning = document.getElementById("cpSendCustomerWarning");
    const statusHelp = document.getElementById("cpStatusHelp");
    if (!select) return;

    const val = select.value;
    const isSynced = Boolean(window.currentDocumentRemoteId);
    const wasSentToCustomer = Boolean(window.currentDocumentEmailSentAt);
    if (statusHelp && wasSentToCustomer) statusHelp.textContent = "";
    const createdOption = select.querySelector('option[value="CREATED"]');
    const sentOption = select.querySelector('option[value="SENT"]');
    if (createdOption) {
        createdOption.textContent = isSynced && !wasSentToCustomer
            ? "Odoslaná do Fakturuj.si"
            : "Vytvorená";
    }
    if (sentOption) sentOption.textContent = "Odoslaná zákazníkovi";

    // Zmena farby selectu
    select.className = "status-select status-" + val;
    
    // Zobrazenie/skrytie ikony
    if (warning && (val === "ACCEPTED" || val === "ORDERED")) {
        warning.style.display = "inline-block";
        warning.title = "CP schválená, je možné vytvoriť faktúru.";
    } else if (warning) {
        warning.style.display = "none";
    }
    if (sendCustomerWarning) {
        sendCustomerWarning.style.display = isSynced && !wasSentToCustomer ? "inline-block" : "none";
    }
}
async function downloadPdfFromModal() {
    try {
        const res = await fetch(`/api/documents/${encodeURIComponent(currentSavedId)}/pdf`);
        if (res.ok) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = url;
            a.download = `dokument_${getDisplayId(currentSavedId)}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            a.remove();
        } else {
            const errorText = await res.text();
            alert("Chyba pri generovaní PDF: " + errorText);
        }
    } catch (err) {
        alert("Chyba komunikácie so serverom.");
    }
}

async function downloadXmlFromModal() {
    try {
        const res = await fetch(`/api/documents/${encodeURIComponent(currentSavedId)}/ubl`);
        if (res.ok) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = url;
            a.download = `dokument_${getDisplayId(currentSavedId)}.xml`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            a.remove();
        } else {
            const errorText = await res.text();
            alert("Chyba pri sťahovaní XML: " + errorText);
        }
    } catch (err) {
        alert("Chyba komunikácie so serverom.");
    }
}
async function downloadXml() {
    if (!currentSavedId) { alert("Najprv musíte dokument uložiť."); return; }
    try {
        const res = await fetch(`/api/documents/${encodeURIComponent(currentSavedId)}/ubl`);
        if (res.ok) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = url;
            a.download = `dokument_${getDisplayId(currentSavedId)}.xml`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            a.remove();
        } else {
            const errorText = await res.text();
            alert("Chyba pri sťahovaní XML: " + errorText);
        }
    } catch (err) {
        alert("Chyba komunikácie so serverom.");
    }
}