// quotation_api.js

function loadSklad(companyId = null) {
  if (!companyId) companyId = document.getElementById("companySelect").value;
  let fileName = "sablona-sklad.xlsx";
  if (companyId && appSettings.perCompany && appSettings.perCompany[companyId]) {
    fileName = appSettings.perCompany[companyId].itemsFileName || "sablona-sklad.xlsx";
  }
  fetch(`/api/items?fileName=${encodeURIComponent(fileName)}`)
    .then(async (res) => {
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Server neodpovedá."); }
      return res.json();
    }).then((data) => {
      skladItems = data.map((item) => { const cleanItem = {}; for (let key in item) { if (item.hasOwnProperty(key)) cleanItem[key.trim()] = item[key]; } return cleanItem; });
      window.isSkladValid = true;
    }).catch((err) => {
      console.error(err); skladItems = []; window.isSkladValid = false;
      alert(`CHYBA: Nepodarilo sa načítať sklad (${fileName}).`);
    });
}

function loadSavedDocument(id, asInvoice = false) {
  return fetch(`/api/documents/${id}`)
    .then((res) => res.json())
    .then((doc) => {
      if (doc.error) {
        alert("Chyba pri načítavaní dokumentu: " + doc.error);
        window.location.href = "/dashboard.html";
        return;
      }

      if (!asInvoice) {
        parentZpDocument = doc.parentDocument || null;
        let adv = 0;
        if (doc.summary && doc.summary.advancePayment) {
          let val = doc.summary.advancePayment;
          if (typeof val === "object") val = val["#text"] || 0;
          adv = parseFloat(String(val).replace(/[^\d.,-]/g, "").replace(",", ".")) || 0;
        }
        advancePaymentAmount = adv;
      }

      currentCompanySnapshot = doc.companySnapshot || null;
      currentClientSnapshot = doc.clientSnapshot || null;
      
      if (currentCompanySnapshot && currentCompanySnapshot.name) {
        let idx = allCompanies.findIndex((c) => String(c.id) === String(doc.companyId));
        if (idx !== -1) allCompanies[idx] = currentCompanySnapshot;
      }
      if (currentClientSnapshot && currentClientSnapshot.name) {
        let idx = allClients.findIndex((c) => String(c.id) === String(doc.clientId));
        if (idx !== -1) allClients[idx] = currentClientSnapshot;
      }

      if (!asInvoice) {
        const rStatus = doc.remoteStatus || "CREATED";
        const isLockedByStatus = (rStatus === "ACCEPTED" || rStatus === "ORDERED" || rStatus === "CONVERTED_TO_INVOICE");
        
        // Ak je stav Schválená, Objednaná alebo Vyfakturovaná, automaticky zamkneme (pokiaľ nie je admin)
        const isAdmin = (currentUserSession && currentUserSession.isAdmin) || sessionStorage.getItem("adminPwd");
        isDocLocked = (doc.isLocked === true || doc.isLocked === "true" || isLockedByStatus) && !isAdmin;
        
        const companyBtn = document.getElementById("changeCompanyBtn");
        if (companyBtn) {
            companyBtn.disabled = true;
            companyBtn.style.opacity = "0.5";
            companyBtn.title = "Dodávateľa nie je možné zmeniť po uložení.";
        }

        const uniqueId = `${doc.companyId}_${doc.number}`;
        const childDocs = allDocsForCheck.filter((d) => String(d.parentDocument) === String(uniqueId));
        const hasZpChild = childDocs.some((d) => d.docType === "ZP" || d.number.includes("ZP"));
        const hasPpChild = childDocs.some((d) => d.docType === "PP" || d.docType === "VF" || d.number.includes("PP") || d.number.includes("FA"));
        const hasPaidChild = childDocs.some((d) => d.isPaid === true || d.isPaid === "true");
        const isPaid = doc.isPaid === true || doc.isPaid === "true";

        if (isPaid || hasPaidChild) isDocLocked = true;

        if (isDocLocked) {
          const displayId = getDisplayId(id);
          let lockReason = "(Zamknuté)";
          if (isPaid) lockReason = "(Zaplatené - Zamknuté)";
          else if (hasPaidChild) lockReason = "(Nadväzujúci doklad je zaplatený - Zamknuté)";
          document.getElementById("pageTitle").innerHTML = `Editor: ${displayId} 🔒 <span style="color:#dc3545; font-size:14px;">${lockReason}</span>`;
          document.querySelector('button[onclick="saveQuotation(false)"]').style.display = "none";
          document.querySelector('button[onclick="discardDraft()"]').style.display = "none";
          document.getElementById("saveCopyBtn").style.display = "none";
        } else {
          document.getElementById("saveCopyBtn").style.display = "inline-block";
        }

        document.getElementById("createZpBtn").style.display = "none";
        document.getElementById("createInvoiceBtn").style.display = "none";
        document.getElementById("createVfBtn").style.display = "none";

        const statusSelectGroup = document.getElementById("cpStatusGroup");
        const statusSelect = document.getElementById("remoteStatusSelect");

        const dType = doc.docType || "CP";
        if (dType === "CP") {
          if (statusSelectGroup) statusSelectGroup.style.display = "block";
          if (statusSelect) statusSelect.value = doc.remoteStatus || "CREATED";
          
          updateCpStatusVisuals();
          
          // OPRAVA: Zmena APPROVED na ACCEPTED a ODSTRÁNENIE podmienky !isDocLocked
          const isApproved = (doc.remoteStatus === "ACCEPTED" || doc.remoteStatus === "ORDERED");
          if (isApproved && !hasZpChild && !hasPpChild) {
            document.getElementById("createZpBtn").style.display = "inline-block";
            document.getElementById("createInvoiceBtn").style.display = "inline-block";
          }
        } else {
        if (statusSelectGroup) statusSelectGroup.style.display = "none";
          if (dType === "ZP") {
            if (isPaid && !hasPpChild) document.getElementById("createVfBtn").style.display = "inline-block";
          }
        }
        
        // NOVÉ: Zobrazenie zaškrtávacieho políčka "Zaplatená" pre ZP, PP a VF
        const paidGroup = document.getElementById("paidStatusGroup");
        if (paidGroup) {
                if (dType === "ZP" || dType === "PP" || dType === "VF") {
                paidGroup.style.display = "block";
                const isPaidCheckbox = document.getElementById("isPaidCheckbox");
                if (isPaidCheckbox) isPaidCheckbox.checked = isPaid;
            } else {
                paidGroup.style.display = "none";
            }
        }

        if (dType === "CP" || dType === "ZP" || dType === "PP" || dType === "VF") {
          document.getElementById("downloadUblBtn").style.display = "inline-block";
        } else {
          document.getElementById("downloadUblBtn").style.display = "none";
        }
        
        if (dType === "CP" || dType === "ZP" || dType === "PP" || dType === "VF") {
          const btnPush = document.getElementById("pushToFakturujBtn");
          btnPush.style.display = "inline-block";
          
          if (doc.remoteId) {
              document.getElementById("sendEmailBtn").style.display = "inline-block";
              window.isDocumentAlreadySent = true; // Uložíme si stav pre kontrolu pri kliknutí
              
              const isAdmin = sessionStorage.getItem("adminPwd") || (currentUserSession && currentUserSession.isAdmin);
              if (!isAdmin) {
                  btnPush.disabled = true;
                  btnPush.style.opacity = "0.5";
                  btnPush.title = "Tento dokument už bol odoslaný do Fakturuj.si.";
              } else {
                  btnPush.disabled = false;
                  btnPush.style.opacity = "1";
                  btnPush.title = "Odoslať znova (Admin).";
              }
          } else {
              document.getElementById("sendEmailBtn").style.display = "none";
              window.isDocumentAlreadySent = false;
              btnPush.disabled = false;
              btnPush.style.opacity = "1";
              btnPush.title = "Odoslať do Fakturuj.si.";
          }
          
        } else {
          document.getElementById("pushToFakturujBtn").style.display = "none";
          document.getElementById("sendEmailBtn").style.display = "none";
        }

      } else {
        isDocLocked = false;
        document.getElementById("saveCopyBtn").style.display = "none";
        document.getElementById("createZpBtn").style.display = "none";
        document.getElementById("createInvoiceBtn").style.display = "none";
        document.getElementById("createVfBtn").style.display = "none";
        
        const paidGroup = document.getElementById("paidStatusGroup");
        if (paidGroup) paidGroup.style.display = "none";
      }

      document.getElementById("companySelect").value = doc.companyId || "";
      document.getElementById("clientSelect").value = doc.clientId || "";
      document.getElementById("showFinalRecipient").checked = doc.showFinalRecipient === true || doc.showFinalRecipient === "true";
      updatePreviewsFromData();

      if (doc.issueDate) document.getElementById("issueDate").value = doc.issueDate;
      if (doc.deliveryDate) document.getElementById("deliveryDate").value = doc.deliveryDate;
      if (!asInvoice && doc.validUntil) document.getElementById("validUntil").value = doc.validUntil;

      document.getElementById("itemsBody").innerHTML = "";
      let items = [];
      if (doc.items && doc.items.item) {
        items = doc.items.item;
        if (!Array.isArray(items)) items = [items];
      }
      if (items.length === 0) addRow();
      else {
        items.forEach((item) => {
          const tr = document.createElement("tr");
          if (item.isGrouped) tr.classList.add("grouped-row");
          if (item.originalItems) {
            if (typeof item.originalItems === "object") tr.dataset.originalItems = JSON.stringify(item.originalItems);
            else tr.dataset.originalItems = item.originalItems;
          }
          const isGrouped = item.isGrouped ? "disabled" : "";
          const isReadOnly = item.isGrouped || isDocLocked ? "readonly" : "";
          const isSelectDisabled = item.isGrouped || isDocLocked ? "disabled" : "";
          tr.innerHTML = `
                    <td><input type="checkbox" class="select-item" ${isGrouped || isDocLocked ? "disabled" : ""}></td>
                    <td><input type="text" class="item-code" value="${item.code || ""}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
                    <td><input type="text" class="item-desc" value="${item.description || ""}" oninput="handleItemSearch(this)" autocomplete="off" ${isReadOnly}></td>
                    <td><input type="number" value="${item.quantity}" min="1" class="item-qty" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td><input type="text" value="${item.unit}" class="item-unit" ${isReadOnly}></td>
                    <td><input type="number" value="${item.price}" step="0.01" min="0" class="item-price" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td><input type="number" value="${item.discount}" min="0" max="100" class="item-discount" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td><select class="item-vat" onchange="calculateTotals()" ${isSelectDisabled}><option value="0" ${item.vat == "0" ? "selected" : ""}>0%</option><option value="23" ${item.vat == "23" ? "selected" : ""}>23%</option></select></td>
                    <td class="item-total" style="font-weight: bold;">${item.total}</td>
                    <td style="display: flex; gap: 5px;">${isDocLocked ? "" : `<button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals()">X</button>`}${item.isGrouped && !isDocLocked ? `<button class="btn btn-primary" style="padding: 5px 10px;" title="Rozbaliť" onclick="ungroupRow(this)">↺</button>` : ""}</td>
                `;
          document.getElementById("itemsBody").appendChild(tr);
        });
      }
      if (isDocLocked) {
        document.getElementById("selectAll").disabled = true;
        document.querySelector('button[onclick="addRow()"]').disabled = true;
        document.querySelector('button[onclick="groupSelected()"]').disabled = true;
      }
      setTimeout(calculateTotals, 50);
    })
    .catch((err) => {
      console.error(err);
      alert("Chyba pri načítavaní dokumentu.");
    });
}

function loadDraft(defaultCompanyId = "") {
  let prefix = "draft_cp_";
  if (docType === "ZP") prefix = "draft_zp_";
  else if (docType === "PP" || docType === "VF") prefix = "draft_pp_";

  const draftStr = localStorage.getItem(prefix + currentDraftNum);
  if (!draftStr) {
    addRow(); addRow(); addRow();
    if (defaultCompanyId) {
      document.getElementById("companySelect").value = defaultCompanyId;
      if (typeof filterClientsForCompany === "function") filterClientsForCompany(defaultCompanyId);
    }
    updatePreviewsFromData();
    return;
  }
  const draft = JSON.parse(draftStr);
  document.getElementById("companySelect").value = draft.companyId || defaultCompanyId;
  document.getElementById("clientSelect").value = draft.clientId || "";
  
  if (typeof filterClientsForCompany === "function") filterClientsForCompany(draft.companyId || defaultCompanyId);

  if (draft.issueDate) document.getElementById("issueDate").value = draft.issueDate;
  if (draft.deliveryDate) document.getElementById("deliveryDate").value = draft.deliveryDate;
  if (draft.validUntil) document.getElementById("validUntil").value = draft.validUntil;
  
  document.getElementById("showFinalRecipient").checked = draft.showFinalRecipient === true;

  if (document.getElementById("remoteStatusSelect")) {
      document.getElementById("remoteStatusSelect").value = draft.remoteStatus || "CREATED";
  }

  updatePreviewsFromData();
  document.getElementById("itemsBody").innerHTML = "";
  if (draft.items) {
      draft.items.forEach((item) => {
        const tr = document.createElement("tr");
        if (item.isGrouped) tr.classList.add("grouped-row");
        if (item.originalItems) tr.dataset.originalItems = item.originalItems;
        const isGrouped = item.isGrouped ? "disabled" : "";
        const isReadOnly = item.isGrouped ? "readonly" : "";
        tr.innerHTML = `
              <td><input type="checkbox" class="select-item" ${isGrouped}></td>
              <td><input type="text" class="item-code" value="${item.code || ''}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
              <td><input type="text" class="item-desc" value="${item.desc || ''}" oninput="handleItemSearch(this); saveDraft();" autocomplete="off" ${isReadOnly}></td>
              <td><input type="number" value="${item.qty || 1}" min="1" class="item-qty" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td><input type="text" value="${item.unit || 'ks'}" class="item-unit" onchange="saveDraft();" ${isReadOnly}></td>
              <td><input type="number" value="${item.price || 0}" step="0.01" min="0" class="item-price" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td><input type="number" value="${item.discount || 0}" min="0" max="100" class="item-discount" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td><select class="item-vat" onchange="calculateTotals(); saveDraft();" ${isGrouped}><option value="0" ${item.vat == "0" ? "selected" : ""}>0%</option><option value="23" ${item.vat == "23" ? "selected" : ""}>23%</option></select></td>
              <td class="item-total" style="font-weight: bold;">0.00 €</td>
              <td style="display: flex; gap: 5px;"><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); saveDraft();">X</button>${item.isGrouped ? `<button class="btn btn-primary" style="padding: 5px 10px;" title="Rozbaliť" onclick="ungroupRow(this); saveDraft();">↺</button>` : ""}</td>
          `;
        document.getElementById("itemsBody").appendChild(tr);
      });
  }
  calculateTotals();
}

function saveDraft() {
  if (currentSavedId) return;
  if (!currentDraftNum || currentDraftNum === "null" || currentDraftNum === "undefined" || currentDraftNum === "NaN") return;

  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const issueDate = document.getElementById("issueDate").value;
  const deliveryDate = document.getElementById("deliveryDate").value;
  const validUntil = document.getElementById("validUntil").value;
  const showFinalRecipient = document.getElementById("showFinalRecipient").checked;
  
  const remoteStatusSelect = document.getElementById("remoteStatusSelect");
  const remoteStatus = (remoteStatusSelect && docType === "CP") ? remoteStatusSelect.value : "CREATED";

  const rows = document.querySelectorAll("#itemsBody tr");
  const items = [];
  rows.forEach((row) => {
    items.push({
      code: row.querySelector(".item-code").value,
      desc: row.querySelector(".item-desc").value,
      qty: row.querySelector(".item-qty").value,
      unit: row.querySelector(".item-unit").value,
      price: row.querySelector(".item-price").value,
      discount: row.querySelector(".item-discount").value,
      vat: row.querySelector(".item-vat").value,
      isGrouped: row.classList.contains("grouped-row"),
      originalItems: row.dataset.originalItems || null,
    });
  });
  const draft = { companyId, clientId, issueDate, deliveryDate, validUntil, items, showFinalRecipient, remoteStatus };

  let prefix = "draft_cp_";
  let nextCounterKey = "next_draft_num";
  if (docType === "ZP") { prefix = "draft_zp_"; nextCounterKey = "next_draft_zp"; }
  else if (docType === "PP" || docType === "VF") { prefix = "draft_pp_"; nextCounterKey = "next_draft_pp"; }

  localStorage.setItem(prefix + currentDraftNum, JSON.stringify(draft));

  let nextNum = parseInt(localStorage.getItem(nextCounterKey) || "1");
  if (isNaN(nextNum)) nextNum = 1;
  if (parseInt(currentDraftNum) >= nextNum) localStorage.setItem(nextCounterKey, parseInt(currentDraftNum) + 1);

  const msg = document.getElementById("autosaveMsg");
  if (msg) { msg.style.display = "inline"; setTimeout(() => (msg.style.display = "none"), 2000); }
  if (typeof renderGlobalDrafts === "function") renderGlobalDrafts();
}

async function saveQuotation(isCopy = false) {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  if (!companyId || !clientId) {
    alert("Prosím, vyberte dodávateľa aj odberateľa.");
    return;
  }
  if (currentSavedId && !isCopy) {
    if (!confirm(`Pozor, dokument bol editovaný.\nPrepíšete pôvodnú verziu. Pokračovať?`)) return;
  }

  const items = [];
  let hasGroupedItems = false;
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    const itemData = {
      code: row.querySelector(".item-code").value,
      description: desc,
      quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value,
      price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0,
      vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    };
    if (row.classList.contains("grouped-row")) {
      hasGroupedItems = true;
      itemData.isGrouped = true;
      itemData.originalItems = row.dataset.originalItems;
    }
    items.push(itemData);
  });
  if (items.length === 0) { alert("Pridajte aspoň jednu položku."); return; }

  const cSnapshot = allCompanies.find((c) => String(c.id) === String(companyId));
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));
  const remoteStatusSelect = document.getElementById("remoteStatusSelect");
  const remoteStatus = (remoteStatusSelect && docType === "CP") ? remoteStatusSelect.value : "CREATED";

  const documentData = {
    issueDate: document.getElementById("issueDate").value,
    deliveryDate: document.getElementById("deliveryDate").value,
    validUntil: document.getElementById("validUntil").value,
    companyId, clientId, hasGroupedItems,
    parentDocument: parentZpDocument || null,
    showFinalRecipient: document.getElementById("showFinalRecipient").checked,
    companySnapshot: cSnapshot,
    clientSnapshot: clSnapshot,
    items: { item: items },
    summary: {
      subtotal: document.getElementById("subtotal").textContent,
      discountTotal: document.getElementById("discountTotal").textContent,
      vatTotal: document.getElementById("vatTotal").textContent,
      grandTotal: document.getElementById("grandTotal").textContent,
      advancePayment: advancePaymentAmount > 0 ? advancePaymentAmount.toFixed(2) + " €" : null,
    },
    remoteStatus: remoteStatus
  };

  if (currentSavedId && !isCopy) {
    documentData.documentNumber = currentSavedId;
  } else if (!currentSavedId && docType === "VF" && advancePaymentAmount > 0) {
    const grandTotalStr = document.getElementById("grandTotal").textContent;
    const finalToPay = parseFloat(grandTotalStr.replace(" €", "").replace(",", ".")) || 0;
    if (finalToPay === 0) documentData.isPaid = true;
  }

  try {
    const response = await fetch("/api/save-document", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: docType, data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      if (!currentSavedId && currentDraftNum) {
        let prefix = "draft_cp_";
        if (docType === "ZP") prefix = "draft_zp_";
        else if (docType === "PP" || docType === "VF") prefix = "draft_pp_";
        localStorage.removeItem(prefix + currentDraftNum);
      }

      if (result.updated) alert(`Zmeny uložené do: ${getDisplayId(result.documentNumber)}`);
      else alert(`Nový dokument bol uložený!\nČíslo: ${getDisplayId(result.documentNumber)}`);

      window.location.href = `/quotation.html?id=${result.documentNumber}`;
    } else alert("Chyba: " + result.error);
  } catch (err) {
    alert("Chyba pri komunikácii so serverom.");
  }
}

// quotation_api.js
// ... (loadSklad, loadSavedDocument, loadDraft, saveDraft, saveQuotation, createInvoiceFromCP, createSettlementInvoice zostávajú rovnaké)

async function createAdvanceInvoice() {
  const amountStr = prompt("Zadajte sumu zálohy (napr. 50% z celkovej sumy):");
  if (!amountStr || isNaN(amountStr)) return;
  const amount = parseFloat(amountStr);

  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = allCompanies.find((c) => String(c.id) === String(companyId));
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  // KOPÍROVANIE POLOŽIEK Z AKTUÁLNEHO DOKUMENTU (CP)
  const items = [];
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    items.push({
      code: row.querySelector(".item-code").value,
      description: desc,
      quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value,
      price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0,
      vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    });
  });

  // Výpočet novej splatnosti pre faktúru
  const today = new Date();
  const issueDateStr = today.toISOString().split("T")[0];
  const cSet = appSettings.perCompany && appSettings.perCompany[companyId] ? appSettings.perCompany[companyId] : appSettings;
  const daysToAdd = parseInt(cSet.faDueDays) || 15;
  const dueDateObj = new Date(today);
  dueDateObj.setDate(dueDateObj.getDate() + daysToAdd);
  const validUntilStr = dueDateObj.toISOString().split("T")[0];

  const documentData = {
    issueDate: issueDateStr,
    deliveryDate: issueDateStr,
    validUntil: validUntilStr,
    companyId, clientId,
    parentDocument: currentSavedId,
    companySnapshot: cSnapshot,
    clientSnapshot: clSnapshot,
    items: { item: items },
    summary: {
      subtotal: document.getElementById("subtotal").textContent,
      discountTotal: document.getElementById("discountTotal").textContent,
      vatTotal: document.getElementById("vatTotal").textContent,
      grandTotal: document.getElementById("grandTotal").textContent,
      advancePayment: amount.toFixed(2) + " €"
    },
  };
  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "ZP", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      alert(`Zálohová faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`);
      window.location.href = `/quotation.html?id=${result.documentNumber}`;
    }
  } catch (err) { alert("Chyba pri vytváraní ZP."); }
}

async function createInvoiceFromCP() {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = allCompanies.find((c) => String(c.id) === String(companyId));
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  const items = [];
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    items.push({
      code: row.querySelector(".item-code").value, description: desc, quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value, price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0, vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    });
  });

  const documentData = {
    issueDate: new Date().toISOString().split("T")[0],
    deliveryDate: new Date().toISOString().split("T")[0],
    validUntil: document.getElementById("validUntil").value,
    companyId, clientId,
    parentDocument: currentSavedId,
    companySnapshot: cSnapshot, clientSnapshot: clSnapshot,
    items: { item: items },
    summary: { subtotal: document.getElementById("subtotal").textContent, discountTotal: document.getElementById("discountTotal").textContent, vatTotal: document.getElementById("vatTotal").textContent, grandTotal: document.getElementById("grandTotal").textContent },
  };

  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "PP", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      alert(`Faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`);
      window.location.href = `/quotation.html?id=${result.documentNumber}`;
    }
  } catch (err) { alert("Chyba pri vytváraní faktúry."); }
}

async function createSettlementInvoice() {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = allCompanies.find((c) => String(c.id) === String(companyId));
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  const items = [];
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    items.push({
      code: row.querySelector(".item-code").value, description: desc, quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value, price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0, vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    });
  });

  const grandTotalStr = document.getElementById("grandTotal").textContent;
  const finalToPay = parseFloat(grandTotalStr.replace(" €", "").replace(",", ".")) || 0;
  
  let isFullyPaid = false;

  // NOVÉ: Kontrola doplatku
  if (finalToPay > 0) {
      alert(`POZOR: Zálohová faktúra nepokrýva celú sumu.\nZostáva doplatiť: ${grandTotalStr}`);
  } else {
      isFullyPaid = true;
  }

  const documentData = {
    issueDate: new Date().toISOString().split("T")[0],
    deliveryDate: new Date().toISOString().split("T")[0],
    validUntil: document.getElementById("validUntil").value,
    companyId, clientId,
    parentDocument: currentSavedId,
    companySnapshot: cSnapshot, clientSnapshot: clSnapshot,
    items: { item: items },
    summary: { 
        subtotal: document.getElementById("subtotal").textContent, 
        discountTotal: document.getElementById("discountTotal").textContent, 
        vatTotal: document.getElementById("vatTotal").textContent, 
        grandTotal: grandTotalStr,
        advancePayment: advancePaymentAmount > 0 ? advancePaymentAmount.toFixed(2) + " €" : null
    },
    isPaid: isFullyPaid // Ak je doplatok 0, automaticky označíme ako zaplatené
  };

  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "VF", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      alert(`Vyúčtovacia faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`);
      window.location.href = `/quotation.html?id=${result.documentNumber}`;
    }
  } catch (err) { alert("Chyba pri vytváraní vyúčtovacej faktúry."); }
}
async function updateRemoteStatus(newState) {
    try {
        const res = await fetch(`/api/documents/${currentSavedId}/state`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state: newState })
        });
        const data = await res.json();
        if (!data.success) alert("Chyba pri zmene stavu: " + data.error);
    } catch (err) {
        alert("Chyba pri komunikácii so serverom.");
    }
}