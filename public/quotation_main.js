// quotation_main.js

let currentCompanySnapshot = null;
let currentClientSnapshot = null;
let skladItems = [];
let allClients = [];
let allCompanies = [];
let allDocsForCheck = [];
let currentDraftNum = null;
let currentSavedId = null;
let isDocLocked = false;
let activeInputElement = null;
let docType = "CP";
let customTextGlobal = "";
let appSettings = {};
let advancePaymentAmount = 0;
let advanceRequestedAmount = 0;
let parentZpDocument = null;
let parentDpDocument = null;
let currentUserSession = null;
let currentAllowedClients = []; 

function getDraftSeries(type) {
  if (type === "ZP") return { prefix: "draft_zp_", counterKey: "next_draft_zp" };
  if (type === "PP" || type === "VF") return { prefix: "draft_pp_", counterKey: "next_draft_pp" };
  return { prefix: "draft_cp_", counterKey: "next_draft_num" };
}

function allocateDraftNumber(type, storage = localStorage) {
  const { prefix, counterKey } = getDraftSeries(type);
  const highestExisting = Object.keys(storage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => Number.parseInt(key.slice(prefix.length), 10))
    .filter((value) => Number.isSafeInteger(value) && value > 0)
    .reduce((highest, value) => Math.max(highest, value), 0);
  const storedNext = Number.parseInt(storage.getItem(counterKey), 10);
  const nextNumber = Math.max(
    Number.isSafeInteger(storedNext) && storedNext > 0 ? storedNext : 1,
    highestExisting + 1,
  );
  try {
    storage.setItem(counterKey, String(nextNumber + 1));
  } catch (error) {
    console.warn("Číselník konceptov sa nepodarilo aktualizovať; ďalšie číslo sa odvodí z uložených konceptov.", error);
  }
  return String(nextNumber);
}

window.onload = async () => {
  await window.globalCompanyReady;
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const draftParam = urlParams.get("draft");
    const idParam = urlParams.get("id");
    const fromParam = urlParams.get("from");
    const fromZpParam = urlParams.get("from_zp");
    const fromDpParam = urlParams.get("from_dp");
    const typeParam = urlParams.get("type");
    const urlCompanyId = urlParams.get("companyId");

    Promise.all([
      fetch("/api/companies").then((res) => res.json()),
      fetch("/api/clients").then((res) => res.json()),
      fetch("/api/documents?year=all").then((res) => res.json()),
      fetch("/api/settings").then((res) => res.json()),
      fetch("/api/auth/status").then((res) => res.json()),
    ]).then(([companies, clients, docs, settings, authData]) => {
        allCompanies = companies;
        allClients = clients;
        allDocsForCheck = docs;
        appSettings = settings;
        customTextGlobal = settings.customText || "";

        if (authData.loggedIn) currentUserSession = authData.user;
        if (settings.topBarColor) {
          const topNav = document.getElementById("mainTopNav");
          if (topNav) topNav.style.backgroundColor = settings.topBarColor;
        }

        renderList("company", allCompanies);
        renderList("client", []); 

        const activeComp = urlCompanyId
          || localStorage.getItem("activeCompanyId")
          || settings.defaultCompanyId
          || settings.activeCompanyId;
        if (activeComp) setActiveCompany(activeComp);
        loadSklad(activeComp);
        initEditor(idParam, draftParam, fromParam, activeComp, fromZpParam, fromDpParam, typeParam);
      })
      .catch((err) => { console.error(err); alert("Chyba pri načítavaní dát zo servera."); });
  } catch (e) { console.error(e); document.getElementById("pageTitle").textContent = "Chyba pri načítaní"; }

  const urlParams = new URLSearchParams(window.location.search);
  if (!urlParams.has("id") && !urlParams.has("draft") && !urlParams.has("from")
    && !urlParams.has("from_zp") && !urlParams.has("from_dp")) {
    window.addEventListener("global-company-change", (event) => {
      const companyId = event.detail?.companyId;
      if (!companyId) return;
      document.getElementById("companySelect").value = companyId;
      filterClientsForCompany(companyId);
      loadSklad(companyId);
      applyVatProfileToEditor();
      calculateTotals();
      updatePreviewsFromData();
    });
  }

  window.onclick = function (event) { if (event.target.classList.contains("modal")) event.target.style.display = "none"; };
  document.addEventListener("click", (e) => {
    const dropdown = document.getElementById("itemDropdown");
    if (dropdown && !dropdown.contains(e.target) && !e.target.classList.contains("item-desc")) dropdown.style.display = "none";
  });
};

function filterClientsForCompany(companyId) {
  if (!companyId) {
    currentAllowedClients = allClients;
  } else {
    currentAllowedClients = allClients.filter((c) => {
      if (!c.allowedCompanies || c.allowedCompanies.length === 0) return true;
      return c.allowedCompanies.includes(String(companyId));
    });
  }
  const searchInput = document.getElementById("clientSearch");
  if (searchInput) searchInput.value = "";
}

function formatDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseCurrencyAmount(value) {
  if (value && typeof value === "object") value = value["#text"] || 0;
  const normalized = String(value ?? "0").replace(/\s/g, "").replace(/[^\d,.-]/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  let numeric = normalized;

  if (lastComma >= 0 && lastDot >= 0) {
    numeric = lastComma > lastDot
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "");
  } else if (lastComma >= 0) {
    numeric = normalized.replace(",", ".");
  }

  const amount = Number(numeric);
  return Number.isFinite(amount) ? amount : 0;
}

function getAdvanceInvoiceAmounts(document) {
  const requestedAmount = [
    document?.advanceRequestedAmount,
    document?.summary?.advanceRequested,
    document?.summary?.advancePayment,
    document?.summary?.grandTotal,
    document?.advanceRequested,
    document?.advancePayment,
    document?.grandTotal,
  ].map(parseCurrencyAmount).find((amount) => amount > 0) || 0;
  const paidTotal = Math.max(
    parseCurrencyAmount(document?.paidTotal),
    parseCurrencyAmount(document?.remotePaidTotal),
  );
  const remoteState = String(document?.remoteStatus || "").toUpperCase();
  const isPaid = document?.isPaid === true
    || document?.isPaid === "true"
    || ["PAID", "CONVERTED_TO_INVOICE"].includes(remoteState);
  const paidAmount = document?.advancePaymentAmount != null
    ? parseCurrencyAmount(document.advancePaymentAmount)
    : isPaid ? Math.max(paidTotal, requestedAmount) : paidTotal;

  return {
    requestedAmount,
    paidAmount: Math.min(requestedAmount, paidAmount),
  };
}

function getDefaultValidUntil(issueDate, companyId, type) {
  const cSet = appSettings.perCompany && appSettings.perCompany[companyId] ? appSettings.perCompany[companyId] : appSettings;
  const configuredDays = type === "CP" ? cSet.cpValidityDays : cSet.faDueDays;
  const daysToAdd = parseInt(configuredDays, 10) || 15;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(issueDate || "");
  const baseDate = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  baseDate.setDate(baseDate.getDate() + daysToAdd);
  return formatDateInput(baseDate);
}

function companyUsesFakturujApi(companyId) {
  return window.fakturujWorkflow.usesApi(companyId, appSettings);
}

function setDefaultDates(companyId, type) {
  const issueDateInput = document.getElementById("issueDate");
  let issueDateVal = issueDateInput.value;
  if (!issueDateVal) {
    issueDateVal = formatDateInput(new Date());
    issueDateInput.value = issueDateVal;
    document.getElementById("deliveryDate").value = issueDateVal;
  }
  document.getElementById("validUntil").value = getDefaultValidUntil(issueDateVal, companyId, type);
}

function loadSklad(companyId = null) {
  if (!companyId) companyId = document.getElementById("companySelect").value;
  if (!companyId) {
    skladItems = [];
    window.isSkladValid = false;
    return;
  }
  fetch(`/api/items?companyId=${encodeURIComponent(companyId)}`)
    .then(async (res) => {
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Server neodpovedá."); }
      return res.json();
      }).then((data) => {
      // Zoradenie podľa kódu (numericky)
      const sortedData = data.sort((a, b) => {
          const codeA = String(a["Kód"] || "");
          const codeB = String(b["Kód"] || "");
          return codeA.localeCompare(codeB, undefined, { numeric: true });
      });
      skladItems = sortedData.map((item) => { const cleanItem = {}; for (let key in item) { if (item.hasOwnProperty(key)) cleanItem[key.trim()] = item[key]; } return cleanItem; });
      window.isSkladValid = true;
    }).catch((err) => {
      console.error(err); skladItems = []; window.isSkladValid = false;
      alert(`CHYBA: Nepodarilo sa načítať cenník firmy ${companyId}.`);
    });
}

function initEditor(idParam, draftParam, fromParam, defaultCompanyId, fromZpParam, fromDpParam, typeParam) {
    if (idParam) {
    currentSavedId = idParam;
    const displayId = getDisplayId(idParam);
    const pageTitle = document.getElementById("pageTitle");
    pageTitle.replaceChildren(document.createTextNode(`Editor: ${displayId} `));
    const autosaveBadge = document.createElement("span");
    autosaveBadge.id = "autosaveMsg";
    autosaveBadge.className = "autosave-badge";
    autosaveBadge.textContent = "Uložené";
    pageTitle.appendChild(autosaveBadge);
    loadSavedDocument(currentSavedId).then(() => {
        // Ak stránku otvára Puppeteer na generovanie PDF, pripravíme ju na tlač (bez otvorenia dialógu)
        if (new URLSearchParams(window.location.search).get("generate_pdf") === "true") {
            setTimeout(() => preparePrint(false), 500);
        }
    });
  } else if (fromDpParam) {
    docType = "DP";
    parentDpDocument = fromDpParam;
    window.currentCreditNoteReference = fromDpParam;
    document.getElementById("pageTitle").textContent = `Nový dobropis k ${getDisplayId(fromDpParam)}`;
    loadSavedDocument(fromDpParam, true).then(() => {
      const issueDate = formatDateInput(new Date());
      document.getElementById("issueDate").value = issueDate;
      document.getElementById("deliveryDate").value = issueDate;
      setDefaultDates(document.getElementById("companySelect").value, "DP");
      calculateTotals();
      updatePreviewsFromData();
      const help = document.getElementById("creditNoteHelp");
      if (help) help.style.display = "block";
    });
  } else if (fromZpParam) {
    docType = "VF"; parentZpDocument = fromZpParam;
    const displayZp = getDisplayId(fromZpParam);
    document.getElementById("pageTitle").textContent = `Nová vyúčtovacia faktúra (zo ${displayZp})`;
    
    const statusGroup = document.getElementById("cpStatusGroup");
    if (statusGroup) statusGroup.style.display = "none";

    fetch(`/api/documents/${encodeURIComponent(fromZpParam)}`).then((res) => res.json()).then((zpDoc) => {
        const { paidAmount } = getAdvanceInvoiceAmounts(zpDoc);
        advanceRequestedAmount = 0;
        advancePaymentAmount = paidAmount;
        document.getElementById("pbsReportNumber").value = zpDoc.pbsReportNumber || "";
        if (zpDoc.parentDocument) {
          loadSavedDocument(zpDoc.parentDocument, true);
          setTimeout(() => { setDefaultDates(document.getElementById("companySelect").value, "VF"); }, 150);
        } else {
          const companyId = zpDoc.companyId || defaultCompanyId;
          document.getElementById("companySelect").value = companyId;
          setActiveCompany(companyId);
          loadSklad(companyId);
          filterClientsForCompany(companyId);
          document.getElementById("clientSelect").value = zpDoc.clientId || "";
          currentCompanySnapshot = zpDoc.companySnapshot || null; currentClientSnapshot = zpDoc.clientSnapshot || null;
          if (currentCompanySnapshot) {
            const companyIndex = allCompanies.findIndex((company) => String(company.id) === String(companyId));
            if (companyIndex !== -1) allCompanies[companyIndex] = currentCompanySnapshot;
          }
          updatePreviewsFromData();
          document.getElementById("itemsBody").innerHTML = "";
          let zpItems = []; if (zpDoc.items && zpDoc.items.item) { zpItems = zpDoc.items.item; if (!Array.isArray(zpItems)) zpItems = [zpItems]; }
          if (zpItems.length > 0) {
            zpItems.forEach((item) => {
              const tr = document.createElement("tr");
              tr.innerHTML = `
                <td><input type="checkbox" class="select-item"></td>
                <td><input type="text" class="item-code" value="${escapeHtml(item.code || "")}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
                <td><input type="text" class="item-desc" value="${escapeHtml(item.description || "")}" oninput="handleItemSearch(this)" autocomplete="off"></td>
                <td><input type="number" value="${escapeHtml(item.quantity || 1)}" min="1" class="item-qty" onchange="calculateTotals()"></td>
                <td><input type="text" value="${escapeHtml(item.unit || "ks")}" class="item-unit"></td>
                <td><input type="number" value="${escapeHtml(item.price || 0)}" step="0.01" min="0" class="item-price" onchange="calculateTotals()"></td>
                <td><input type="number" value="${escapeHtml(item.discount || 0)}" min="0" max="100" class="item-discount" onchange="calculateTotals()"></td>
                <td class="vat-column"><select class="item-vat" onchange="calculateTotals()">${getVatRateOptions(item.vat)}</select></td>
                <td class="item-total" style="font-weight: bold;">${escapeHtml(item.total || "0.00 €")}</td>
                <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals()">X</button></td>
              `;
              document.getElementById("itemsBody").appendChild(tr);
            });
          }
          applyVatProfileToEditor();
          calculateTotals();
          updatePreviewsFromData();
        }
      });
  } else {
    const statusGroup = document.getElementById("cpStatusGroup");
    if (statusGroup) statusGroup.style.display = (typeParam === "CP" || !typeParam) ? "block" : "none";

    if (fromParam) {
      docType = "PP";
      document.getElementById("pageTitle").textContent = "Nová faktúra (z CP)";
      if (statusGroup) statusGroup.style.display = "none";
      loadSavedDocument(fromParam, true);
    } else if (draftParam) {
      currentDraftNum = draftParam;
      if (typeParam === "ZP") docType = "ZP";
      else if (typeParam === "PP") docType = "PP";
      let title = docType === "ZP" ? "Zálohová faktúra" : docType === "PP" ? "Faktúra" : "Cenová ponuka";
      document.getElementById("pageTitle").textContent = `Nová ${title} (koncept ${currentDraftNum})`;
      loadDraft(defaultCompanyId);
    } else {
      if (typeParam === "ZP") docType = "ZP";
      else if (typeParam === "PP") docType = "PP";
      currentDraftNum = allocateDraftNumber(docType);
      let title = docType === "ZP" ? "Zálohová faktúra" : docType === "PP" ? "Faktúra" : "Cenová ponuka";
      document.getElementById("pageTitle").textContent = `Nová ${title}`;
      addRow(); addRow(); addRow();
      if (defaultCompanyId) {
          document.getElementById("companySelect").value = defaultCompanyId;
          filterClientsForCompany(defaultCompanyId);
      }
      updatePreviewsFromData();
      if (typeof setDefaultDates === "function" && defaultCompanyId) setDefaultDates(defaultCompanyId, docType);
      saveDraft();
    }
  }
  const selectedCompanyId = document.getElementById("companySelect").value || defaultCompanyId;
  if (!companyUsesFakturujApi(selectedCompanyId)) {
    const statusGroup = document.getElementById("cpStatusGroup");
    if (statusGroup) statusGroup.style.display = "none";
  }
  updateDocumentReferenceFields();
}