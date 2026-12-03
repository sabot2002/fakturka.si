// quotation_ui.js

function getDisplayId(id) { return !id ? "Koncept" : id.split("_").pop(); }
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
    div.innerHTML = `<div class="list-item-name">${item.name}</div><div class="list-item-details">IČO: ${item.ico || "-"} | DIČ: ${item.dic || "-"}</div>`;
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
    document.getElementById("previewClientDetails").textContent = `IČO: ${item.ico || "-"} | DIČ: ${item.dic || "-"}`;
    closeModal("clientModal");
  } else {
    document.getElementById("companySelect").value = item.id;
    document.getElementById("previewCompanyName").textContent = item.name;
    document.getElementById("previewCompanyDetails").textContent = `IČO: ${item.ico || "-"} | DIČ: ${item.dic || "-"}`;
    closeModal("companyModal");
    if (typeof filterClientsForCompany === "function") filterClientsForCompany(item.id);
    if (!currentSavedId && typeof setDefaultDates === "function") setDefaultDates(item.id, docType);
  }
  if (!currentSavedId) saveDraft();
}
function updatePreviewsFromData() {
  const cId = document.getElementById("companySelect").value;
  const clId = document.getElementById("clientSelect").value;
  const company = allCompanies.find((c) => String(c.id) === String(cId));
  if (company) {
    document.getElementById("previewCompanyName").textContent = company.name;
    document.getElementById("previewCompanyDetails").textContent = `IČO: ${company.ico || "-"} | DIČ: ${company.dic || "-"}`;
  } else {
    document.getElementById("previewCompanyName").textContent = "-- Nevybraná firma --";
    document.getElementById("previewCompanyDetails").textContent = "IČO: - | DIČ: -";
  }
  const client = allClients.find((c) => String(c.id) === String(clId));
  if (client) {
    document.getElementById("previewClientName").textContent = client.name;
    document.getElementById("previewClientDetails").textContent = `IČO: ${client.ico || "-"} | DIČ: ${client.dic || "-"}`;
  } else {
    document.getElementById("previewClientName").textContent = "-- Nevybraný zákazník --";
    document.getElementById("previewClientDetails").textContent = "IČO: - | DIČ: -";
  }
}
function toggleAll(source) { document.querySelectorAll(".select-item").forEach((cb) => { if (!cb.disabled) cb.checked = source.checked; }); }

function addRow() {
  const tbody = document.getElementById("itemsBody");
  const tr = document.createElement("tr");
  tr.innerHTML = `
      <td><input type="checkbox" class="select-item"></td>
      <td><input type="text" class="item-code" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
      <td><input type="text" placeholder="Kód alebo názov..." class="item-desc" oninput="handleItemSearch(this); if(!currentSavedId) saveDraft();" autocomplete="off"></td>
      <td><input type="number" value="1" min="1" class="item-qty" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td><input type="text" value="ks" class="item-unit" onchange="if(!currentSavedId) saveDraft();"></td>
      <td><input type="number" value="0.00" step="0.01" min="0" class="item-price" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td><input type="number" value="0" min="0" max="100" class="item-discount" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
      <td><select class="item-vat" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"><option value="0">0%</option><option value="23">23%</option></select></td>
      <td class="item-total" style="font-weight: bold;">0.00 €</td>
      <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button></td>
  `;
  tbody.appendChild(tr);
}
function groupSelected() {
  const rows = document.querySelectorAll("#itemsBody tr");
  let selectedRows = [], totalBasePrice = 0, originalItems = [];
  rows.forEach((row) => {
    const checkbox = row.querySelector(".select-item");
    if (checkbox && checkbox.checked) {
      const qty = parseFloat(row.querySelector(".item-qty").value) || 0;
      const price = parseFloat(row.querySelector(".item-price").value) || 0;
      const discount = parseFloat(row.querySelector(".item-discount").value) || 0;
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
      <td><select class="item-vat" disabled><option value="0">0%</option></select></td>
      <td class="item-total" style="font-weight: bold;">${totalBasePrice.toFixed(2)} €</td>
      <td style="display: flex; gap: 5px;"><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button><button class="btn btn-primary" style="padding: 5px 10px;" onclick="ungroupRow(this); if(!currentSavedId) saveDraft();">↺</button></td>
  `;
  document.getElementById("itemsBody").appendChild(tr);
  document.getElementById("selectAll").checked = false;
  calculateTotals();
  if (!currentSavedId) saveDraft();
}
function ungroupRow(buttonElement) {
  const row = buttonElement.closest("tr");
  let originalItems = [];
  try {
    if (!row.dataset.originalItems) throw new Error("Chýbajú dáta");
    originalItems = JSON.parse(row.dataset.originalItems);
    if (typeof originalItems === "string") originalItems = JSON.parse(originalItems);
    if (!Array.isArray(originalItems)) originalItems = [originalItems];
  } catch (e) { alert("Chyba: Nepodarilo sa načítať skryté položky."); return; }
  row.remove();
  originalItems.forEach((item) => {
    const tr = document.createElement("tr");
    tr.classList.add("just-ungrouped");
    tr.innerHTML = `
          <td><input type="checkbox" class="select-item" checked></td> 
          <td><input type="text" class="item-code" value="${item.code}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
          <td><input type="text" class="item-desc" value="${item.desc}" oninput="handleItemSearch(this); if(!currentSavedId) saveDraft();" autocomplete="off"></td>
          <td><input type="number" value="${item.qty}" min="1" class="item-qty" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td><input type="text" value="${item.unit}" class="item-unit" onchange="if(!currentSavedId) saveDraft();"></td>
          <td><input type="number" value="${item.price}" step="0.01" min="0" class="item-price" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td><input type="number" value="${item.discount}" min="0" max="100" class="item-discount" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"></td>
          <td><select class="item-vat" onchange="calculateTotals(); if(!currentSavedId) saveDraft();"><option value="0" ${item.vat == "0" ? "selected" : ""}>0%</option><option value="23" ${item.vat == "23" ? "selected" : ""}>23%</option></select></td>
          <td class="item-total" style="font-weight: bold;">${item.total}</td>
          <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); if(!currentSavedId) saveDraft();">X</button></td>
      `;
    document.getElementById("itemsBody").appendChild(tr);
  });
  document.getElementById("selectAll").checked = false;
  calculateTotals();
}
function calculateTotals() {
  let subtotal = 0, vatTotal = 0, discountTotal = 0;
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const qty = parseFloat(row.querySelector(".item-qty").value) || 0;
    const price = parseFloat(row.querySelector(".item-price").value) || 0;
    const discount = parseFloat(row.querySelector(".item-discount").value) || 0;
    const vatRate = parseFloat(row.querySelector(".item-vat").value) || 0;
    const rowDiscountValue = qty * price * (discount / 100);
    discountTotal += rowDiscountValue;
    const rowSub = qty * price * (1 - discount / 100);
    const rowVat = rowSub * (vatRate / 100);
    row.querySelector(".item-total").textContent = (rowSub + rowVat).toFixed(2) + " €";
    subtotal += rowSub;
    vatTotal += rowVat;
  });
  document.getElementById("subtotal").textContent = subtotal.toFixed(2) + " €";
  document.getElementById("discountTotal").textContent = discountTotal.toFixed(2) + " €";
  document.getElementById("vatTotal").textContent = vatTotal.toFixed(2) + " €";
  let rawTotal = subtotal + vatTotal;
  if (advancePaymentAmount > 0) {
    document.getElementById("advancePaymentRow").style.display = "table-row";
    document.getElementById("advancePaymentTotal").textContent = "-" + advancePaymentAmount.toFixed(2) + " €";
    let finalToPay = Math.max(0, rawTotal - advancePaymentAmount);
    document.getElementById("grandTotal").textContent = finalToPay.toFixed(2) + " €";
  } else {
    document.getElementById("advancePaymentRow").style.display = "none";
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
  row.querySelector(".item-vat").value = vat;
  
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

function preparePrint(doPrint = true) {
  let docTitle = "Cenová ponuka:";
  if (docType === "PP" || docType === "VF") docTitle = "Faktúra:";
  if (docType === "ZP") docTitle = "Zálohová faktúra:";
  document.getElementById("p-doc-type-title").textContent = docTitle;
  document.getElementById("p-doc-number").textContent = getDisplayId(currentSavedId);

  const dateFormat = appSettings.dateFormat || "DD.MM.YYYY";
  const rawIssueDate = document.getElementById("issueDate").value;
  const rawDeliveryDate = document.getElementById("deliveryDate").value;
  const rawValidDate = document.getElementById("validUntil").value;

  document.getElementById("p-date-issue-2").textContent = formatDate(rawIssueDate, dateFormat);
  document.getElementById("p-date-valid-2").textContent = formatDate(rawValidDate, dateFormat);
  document.getElementById("p-delivery-date").textContent = formatDate(rawDeliveryDate, dateFormat);
  document.getElementById("p-date-issue-cp").textContent = formatDate(rawIssueDate, dateFormat);
  document.getElementById("p-date-valid-cp").textContent = formatDate(rawValidDate, dateFormat);

  const cId = document.getElementById("companySelect").value;
  let company = currentCompanySnapshot || allCompanies.find((c) => String(c.id) === String(cId));

  let filePrefix = "Dokument";
  if (docType === "CP") filePrefix = "Cenova_ponuka";
  else if (docType === "ZP") filePrefix = "Zalohova_faktura";
  else if (docType === "PP" || docType === "VF") filePrefix = "Faktura";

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
      document.getElementById("p-company-icdph").textContent = "Nie sme platca DPH";
    }

    document.getElementById("p-company-dph-note").textContent = company.dphNote || "";
    document.getElementById("p-company-register-note").textContent = company.registerNote || "";
    document.getElementById("p-company-dph-note-bottom").textContent = company.dphNoteBottom || "";
    document.getElementById("p-bank-connection").textContent = company.bankConnection || "";
    document.getElementById("p-iban").textContent = company.iban || "";

    let contactPerson = "", contactPhone = "", contactEmail = "";
    if (currentUserSession && !currentUserSession.isAdmin) {
      const uKey = currentUserSession.key;
      const userSettings = appSettings.users ? appSettings.users[uKey] : null;
      if (userSettings) {
         contactPerson = userSettings.contactPerson || userSettings.name || currentUserSession.name;
         contactPhone = userSettings.phone || currentUserSession.phone || "";
         contactEmail = userSettings.email || currentUserSession.email || "";
      } else {
         contactPerson = currentUserSession.name || ""; contactPhone = currentUserSession.phone || ""; contactEmail = currentUserSession.email || "";
      }
    } else {
      const mainUserId = cSet.mainUserId;
      if (mainUserId && appSettings.users && appSettings.users[mainUserId]) {
        const mainUser = appSettings.users[mainUserId];
        contactPerson = mainUser.contactPerson || mainUser.name || "";
        contactPhone = mainUser.phone || ""; contactEmail = mainUser.email || "";
      } else { contactPerson = "Meno osoby"; contactPhone = "+421 ..."; contactEmail = "email@firma.sk"; }
    }

    document.getElementById("p-contact-person").textContent = contactPerson;
    document.getElementById("p-contact-phone").textContent = contactPhone;
    document.getElementById("p-contact-email").textContent = contactEmail;

    let paymentMethod = docType === "CP" ? (cSet.cpPaymentMethod || "Prevodom") : (cSet.faPaymentMethod || "Prevodom");
    document.getElementById("p-payment-method-cp").textContent = paymentMethod;
    document.getElementById("p-payment-method-2").textContent = paymentMethod;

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
    document.getElementById("p-invoice-footer").textContent = cSet.invoiceFooterText || "Faktúra slúži zároveň ako dodací list";
    document.getElementById("p-custom-text").textContent = "";
    let vs = currentSavedId ? getDisplayId(currentSavedId).replace(/[^0-9]/g, "") : "0";
    document.getElementById("p-vs").textContent = vs;
    document.getElementById("p-ks").textContent = cSet.constantSymbol || "0008";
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
    const price = parseFloat(row.querySelector(".item-price").value).toFixed(2);
    const discount = row.querySelector(".item-discount").value;
    const vat = row.querySelector(".item-vat").value;
    const totalStr = row.querySelector(".item-total").textContent;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="text-align: center;">${code}</td><td>${desc}</td><td style="text-align: center;">${qty}</td>
      <td style="text-align: center;">${unit}</td><td style="text-align: right;">${price} €</td>
      <td style="text-align: center;">${discount}%</td><td style="text-align: center;">${vat}%</td><td style="text-align: right;">${totalStr}</td>
    `;
    printBody.appendChild(tr);
  });

  document.getElementById("p-subtotal").textContent = document.getElementById("subtotal").textContent;
  document.getElementById("p-vat").textContent = document.getElementById("vatTotal").textContent;
  document.getElementById("p-discount").textContent = document.getElementById("discountTotal").textContent;

  const advanceRow = document.getElementById("p-advance-row");
  if (advancePaymentAmount > 0) {
    advanceRow.style.display = "flex";
    document.getElementById("p-advance-amount").textContent = "-" + advancePaymentAmount.toFixed(2) + " €";
  } else { advanceRow.style.display = "none"; }
  document.getElementById("p-grandtotal").textContent = document.getElementById("grandTotal").textContent;

  const printLogo = document.getElementById("p-logo");
  const triggerPrint = () => { 
      window.isPdfReady = true; // <-- NOVÉ: Signál pre Puppeteer
      if (doPrint) setTimeout(() => window.print(), 100); 
  };
  if (printLogo.src && printLogo.style.display !== "none") {
    if (printLogo.complete) triggerPrint();
    else { printLogo.onload = triggerPrint; printLogo.onerror = triggerPrint; }
  } else { triggerPrint(); }
}


async function pushToFakturuj() {
  if (!currentSavedId) { alert("Najprv musíte dokument uložiť."); return; }

  // NOVÉ: Kontrola, či už nebol odoslaný
  if (window.isDocumentAlreadySent) {
      const isAdmin = sessionStorage.getItem("adminPwd") || (currentUserSession && currentUserSession.isAdmin);
      if (!isAdmin) {
          alert("Tento dokument už bol odoslaný do Fakturuj.si. Iba administrátor ho môže odoslať znova.");
          return;
      } else {
          if (!confirm("POZOR: Tento dokument už raz bol odoslaný do Fakturuj.si.\nNaozaj ho chcete odoslať znova?")) return;
      }
  }
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const client = allClients.find(c => String(c.id) === String(clientId));

  const remoteIdObj = client.fakturujIds ? (client.fakturujIds[companyId] || client.fakturujIds) : null;
  const remoteClientId = remoteIdObj ? remoteIdObj.client : null;

  if (!remoteClientId) {
      const goToClients = confirm("POZOR: Vybraný klient ešte nie je zosynchronizovaný s Fakturuj.si pre túto firmu.\n\nChcete prejsť do sekcie Klienti?");
      if (goToClients) window.location.href = "/clients.html";
      return;
  }

  const btn = document.getElementById("pushToFakturujBtn");
  const originalText = btn.innerHTML;
  btn.innerHTML = "Odosielam..."; btn.disabled = true;

  try {
    // Posielame bez e-mailu, len čisté dáta
    const res = await fetch(`/api/push-to-fakturuj/${currentSavedId}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sendToCustomer: false })
    });
    const data = await res.json();
    if (data.success) {
        alert("Dokument bol úspešne odoslaný do Fakturuj.si!");
        // Zobrazíme tlačidlo pre e-mail
        document.getElementById("sendEmailBtn").style.display = "inline-block";
        // Obnovíme stránku, aby sa načítali nové stavy a prepísal sa dokument
        window.location.reload();
    } else {
        alert("Chyba: " + data.error);
    }
  } catch (err) { alert("Chyba pri komunikácii so serverom."); }
  finally { btn.innerHTML = originalText; btn.disabled = false; }
}

// NOVÉ: Funkcia pre otvorenie modálneho okna
function openEmailModal() {
    const clientId = document.getElementById("clientSelect").value;
    const client = allClients.find(c => String(c.id) === String(clientId));
    
    if (!client || !client.email) {
        alert("Klient nemá vyplnený e-mail.");
        return;
    }

    document.getElementById("emailTo").value = client.email;
    
    // Predvyplnenie textu
    document.getElementById("emailSubject").value = `Dokument ${getDisplayId(currentSavedId)}`;
    document.getElementById("emailBody").value = `Dobrý deň,\n\nv prílohe Vám zasielame dokument ${getDisplayId(currentSavedId)}.\n\nS pozdravom,\nVertis, s.r.o.`;
    
    // Zobrazenie základných príloh
    document.getElementById("emailAttachments").innerHTML = `<li>PDF (${getDisplayId(currentSavedId)}.pdf)</li><li>XML (pre Peppol)</li>`;
    
    // Reset custom inputu
    document.getElementById("emailCustomAttachments").value = "";
    
    document.getElementById("emailModal").style.display = "block";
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
    btn.innerHTML = "Odosielam..."; btn.disabled = true;

    const to = document.getElementById("emailTo").value;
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
    for (let i = 0; i < customFiles.length; i++) {
        formData.append("attachments", customFiles[i]);
    }

    try {
        const res = await fetch(`/api/send-email/${currentSavedId}`, {
            method: "POST",
            body: formData
        });
        const data = await res.json();
        
        if (data.success) {
            alert("E-mail bol úspešne odoslaný.");
            document.getElementById("emailModal").style.display = "none";
            
            const statusSelect = document.getElementById("remoteStatusSelect");
            if (statusSelect && docType === "CP") {
                statusSelect.value = "SENT";
                await updateRemoteStatus("SENT");
            }
        } else {
            alert("Chyba pri odosielaní e-mailu: " + data.error);
        }
    } catch (err) {
        alert("Chyba pri komunikácii so serverom.");
    } finally {
        btn.innerHTML = "Odoslať e-mail"; btn.disabled = false;
    }
}
function togglePaidStatus() {
    if (!currentSavedId) {
        alert("Najprv uložte dokument.");
        document.getElementById("isPaidCheckbox").checked = false;
        return;
    }
    const isChecked = document.getElementById("isPaidCheckbox").checked;
    fetch(`/api/documents/${currentSavedId}/paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid: isChecked })
    }).then(res => res.json()).then(data => {
        if (data.success) {
            alert(isChecked ? "Dokument označený ako zaplatený." : "Značka zaplatenej faktúry odstránená.");
            window.location.reload();
        } else {
            alert("Chyba: " + data.error);
            document.getElementById("isPaidCheckbox").checked = !isChecked;
        }
    });
}
function updateCpStatusVisuals() {
    const select = document.getElementById("remoteStatusSelect");
    const warning = document.getElementById("cpStatusWarning");
    if (!select || !warning) return;

    const val = select.value;
    // Zmena farby selectu
    select.className = "status-select status-" + val;
    
    // Zobrazenie/skrytie ikony
    if (val === "ACCEPTED" || val === "ORDERED") {
        warning.style.display = "inline-block";
        warning.title = "CP schválená, je možné vytvoriť faktúru.";
    } else {
        warning.style.display = "none";
    }
}
async function downloadPdfFromModal() {
    try {
        const res = await fetch(`/api/documents/${currentSavedId}/pdf`);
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
        const res = await fetch(`/api/documents/${currentSavedId}/ubl`);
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
        const res = await fetch(`/api/documents/${currentSavedId}/ubl`);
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