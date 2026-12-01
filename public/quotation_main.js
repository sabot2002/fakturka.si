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
let parentZpDocument = null;
let currentUserSession = null;
let currentAllowedClients = []; 

window.onload = () => {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const draftParam = urlParams.get("draft");
    const idParam = urlParams.get("id");
    const fromParam = urlParams.get("from");
    const fromZpParam = urlParams.get("from_zp");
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

        const activeComp = urlCompanyId || settings.activeCompanyId || settings.defaultCompanyId;
        loadSklad(activeComp);
        initEditor(idParam, draftParam, fromParam, activeComp, fromZpParam, typeParam);
      })
      .catch((err) => { console.error(err); alert("Chyba pri načítavaní dát zo servera."); });
  } catch (e) { console.error(e); document.getElementById("pageTitle").textContent = "Chyba pri načítaní"; }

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

function setDefaultDates(companyId, type) {
  let issueDateVal = document.getElementById("issueDate").value;
  let baseDate = new Date();
  if (issueDateVal) baseDate = new Date(issueDateVal);
  else {
    document.getElementById("issueDate").valueAsDate = baseDate;
    document.getElementById("deliveryDate").valueAsDate = baseDate;
  }
  const cSet = appSettings.perCompany && appSettings.perCompany[companyId] ? appSettings.perCompany[companyId] : appSettings;
  let daysToAdd = type === "CP" ? (cSet.cpValidityDays || 15) : (cSet.faDueDays || 15);
  const nextDate = new Date(baseDate);
  nextDate.setDate(nextDate.getDate() + parseInt(daysToAdd));
  document.getElementById("validUntil").valueAsDate = nextDate;
}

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
      alert(`CHYBA: Nepodarilo sa načítať sklad (${fileName}).`);
    });
}

function initEditor(idParam, draftParam, fromParam, defaultCompanyId, fromZpParam, typeParam) {
    if (idParam) {
    currentSavedId = idParam;
    const displayId = getDisplayId(idParam);
    document.getElementById("pageTitle").innerHTML = `Editor: ${displayId} <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    loadSavedDocument(currentSavedId).then(() => {
        // Ak stránku otvára Puppeteer na generovanie PDF, pripravíme ju na tlač (bez otvorenia dialógu)
        if (new URLSearchParams(window.location.search).get("generate_pdf") === "true") {
            setTimeout(() => preparePrint(false), 500);
        }
    });
  } else if (fromZpParam) {
    docType = "VF"; parentZpDocument = fromZpParam;
    const displayZp = getDisplayId(fromZpParam);
    document.getElementById("pageTitle").innerHTML = `Nová vyúčtovacia faktúra (zo ${displayZp})`;
    
    const statusGroup = document.getElementById("cpStatusGroup");
    if (statusGroup) statusGroup.style.display = "none";

    fetch(`/api/documents/${fromZpParam}`).then((res) => res.json()).then((zpDoc) => {
        let zpSum = 0;
        if (zpDoc && zpDoc.summary && zpDoc.summary.grandTotal) {
          let val = zpDoc.summary.grandTotal; if (typeof val === "object") val = val["#text"] || 0;
          zpSum = parseFloat(String(val).replace(/[^\d.,-]/g, "").replace(",", ".")) || 0;
        }
        advancePaymentAmount = zpSum;
        if (zpDoc.parentDocument) {
          loadSavedDocument(zpDoc.parentDocument, true);
          setTimeout(() => { setDefaultDates(document.getElementById("companySelect").value, "VF"); }, 150);
        } else {
          document.getElementById("companySelect").value = zpDoc.companyId || defaultCompanyId;
          document.getElementById("clientSelect").value = zpDoc.clientId || "";
          currentCompanySnapshot = zpDoc.companySnapshot || null; currentClientSnapshot = zpDoc.clientSnapshot || null;
          updatePreviewsFromData();
          document.getElementById("itemsBody").innerHTML = "";
          let zpItems = []; if (zpDoc.items && zpDoc.items.item) { zpItems = zpDoc.items.item; if (!Array.isArray(zpItems)) zpItems = [zpItems]; }
          if (zpItems.length > 0) {
            zpItems.forEach((item) => {
              const tr = document.createElement("tr");
              tr.innerHTML = `
                <td><input type="checkbox" class="select-item"></td>
                <td><input type="text" class="item-code" value="${item.code || ""}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
                <td><input type="text" class="item-desc" value="${item.description || ""}" oninput="handleItemSearch(this)" autocomplete="off"></td>
                <td><input type="number" value="${item.quantity || 1}" min="1" class="item-qty" onchange="calculateTotals()"></td>
                <td><input type="text" value="${item.unit || "ks"}" class="item-unit"></td>
                <td><input type="number" value="${item.price || 0}" step="0.01" min="0" class="item-price" onchange="calculateTotals()"></td>
                <td><input type="number" value="${item.discount || 0}" min="0" max="100" class="item-discount" onchange="calculateTotals()"></td>
                <td><select class="item-vat" onchange="calculateTotals()"><option value="0" ${item.vat == "0" ? "selected" : ""}>0%</option><option value="23" ${item.vat == "23" ? "selected" : ""}>23%</option></select></td>
                <td class="item-total" style="font-weight: bold;">${item.total || "0.00 €"}</td>
                <td><button class="btn btn-secondary" style="padding: 5px 10px; background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals()">X</button></td>
              `;
              document.getElementById("itemsBody").appendChild(tr);
            });
          }
        }
      });
  } else {
    const statusGroup = document.getElementById("cpStatusGroup");
    if (statusGroup) statusGroup.style.display = (typeParam === "CP" || !typeParam) ? "block" : "none";

    if (fromParam) {
      docType = "PP";
      document.getElementById("pageTitle").innerHTML = `Nová faktúra (z CP)`;
      if (statusGroup) statusGroup.style.display = "none";
      loadSavedDocument(fromParam, true);
    } else if (draftParam) {
      currentDraftNum = draftParam;
      if (typeParam === "ZP") docType = "ZP";
      else if (typeParam === "PP") docType = "PP";
      let title = docType === "ZP" ? "Zálohová faktúra" : docType === "PP" ? "Faktúra" : "Cenová ponuka";
      document.getElementById("pageTitle").innerHTML = `Nová ${title} (koncept ${currentDraftNum})`;
      loadDraft(defaultCompanyId);
    } else {
            const urlDraft = new URLSearchParams(window.location.search).get("draft");
      if (urlDraft) {
          currentDraftNum = urlDraft;
      } else {
          const lastKey = localStorage.getItem("last_draft_num");
          const candidate = lastKey || Date.now().toString().slice(-4);
          currentDraftNum = candidate;
          localStorage.setItem("last_draft_num", candidate);
      }
      if (typeParam === "ZP") docType = "ZP";
      else if (typeParam === "PP") docType = "PP";
      let title = docType === "ZP" ? "Zálohová faktúra" : docType === "PP" ? "Faktúra" : "Cenová ponuka";
      document.getElementById("pageTitle").innerHTML = `Nová ${title}`;
      addRow(); addRow(); addRow();
      if (defaultCompanyId) {
          document.getElementById("companySelect").value = defaultCompanyId;
          filterClientsForCompany(defaultCompanyId);
      }
      updatePreviewsFromData();
      if (typeof setDefaultDates === "function" && defaultCompanyId) setDefaultDates(defaultCompanyId, docType);
    }
  }
}