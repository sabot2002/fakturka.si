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
    ])
      .then(([companies, clients, docs, settings, authData]) => {
        allCompanies = companies;
        allClients = clients;
        allDocsForCheck = docs;
        appSettings = settings;
        customTextGlobal = settings.customText || "";

        if (authData.loggedIn) {
          currentUserSession = authData.user;
        }

        if (settings.topBarColor) {
          const topNav = document.getElementById("mainTopNav");
          if (topNav) topNav.style.backgroundColor = settings.topBarColor;
        }

        renderList("company", allCompanies);
        renderList("client", allClients);

        const activeComp =
          urlCompanyId || settings.activeCompanyId || settings.defaultCompanyId;

        loadSklad(activeComp);

        initEditor(
          idParam,
          draftParam,
          fromParam,
          activeComp,
          fromZpParam,
          typeParam,
        );
      })
      .catch((err) => {
        console.error(err);
        alert("Chyba pri načítavaní dát zo servera.");
      });
  } catch (e) {
    console.error(e);
    document.getElementById("pageTitle").textContent = "Chyba pri načítaní";
  }

  window.onclick = function (event) {
    if (event.target.classList.contains("modal"))
      event.target.style.display = "none";
  };

  document.addEventListener("click", (e) => {
    const dropdown = document.getElementById("itemDropdown");
    if (
      dropdown &&
      !dropdown.contains(e.target) &&
      !e.target.classList.contains("item-desc")
    )
      dropdown.style.display = "none";
  });
};

function filterClientsForCompany(companyId) {
  // Nová logika: Zobrazíme len tých, ktorí majú rolu "client"
  let filtered = allClients.filter((c) => c.roles && c.roles.includes("client"));

  // Ak je zvolená firma, filtrujeme aj podľa allowedCompanies
  if (companyId) {
    filtered = filtered.filter((c) => {
      if (!c.allowedCompanies || c.allowedCompanies.length === 0) return true;
      return c.allowedCompanies.includes(String(companyId));
    });
  }

  renderList("client", filtered);
}

// Pomocná funkcia na nastavenie predvolených dátumov
function setDefaultDates(companyId, type) {
  // 1. Zistíme, aký dátum vystavenia máme v políčku. Ak je prázdny, použijeme dnešný.
  let issueDateVal = document.getElementById("issueDate").value;
  let baseDate = new Date();
  if (issueDateVal) {
    baseDate = new Date(issueDateVal);
  } else {
    document.getElementById("issueDate").valueAsDate = baseDate;
    document.getElementById("deliveryDate").valueAsDate = baseDate;
  }

  const cSet =
    appSettings.perCompany && appSettings.perCompany[companyId]
      ? appSettings.perCompany[companyId]
      : appSettings;

  let daysToAdd = 15;
  if (type === "CP") {
    daysToAdd = cSet.cpValidityDays || 15;
  } else {
    daysToAdd = cSet.faDueDays || 15;
  }

  // 2. Pripočítame dni k základnému dátumu (dátumu vystavenia)
  const nextDate = new Date(baseDate);
  nextDate.setDate(nextDate.getDate() + parseInt(daysToAdd));
  document.getElementById("validUntil").valueAsDate = nextDate;
}

function loadSklad(companyId = null) {
  if (!companyId) {
    companyId = document.getElementById("companySelect").value;
  }

  let fileName = "sablona-sklad.xlsx";
  if (
    companyId &&
    appSettings.perCompany &&
    appSettings.perCompany[companyId]
  ) {
    fileName =
      appSettings.perCompany[companyId].itemsFileName || "sablona-sklad.xlsx";
  }

  fetch(`/api/items?fileName=${encodeURIComponent(fileName)}`)
    .then(async (res) => {
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Server neodpovedá.");
      }
      return res.json();
    })
    .then((data) => {
      skladItems = data.map((item) => {
        const cleanItem = {};
        for (let key in item) {
          if (item.hasOwnProperty(key)) cleanItem[key.trim()] = item[key];
        }
        return cleanItem;
      });
      window.isSkladValid = true;
    })
    .catch((err) => {
      console.error(err);
      skladItems = [];
      window.isSkladValid = false;
      alert(
        `CHYBA: Nepodarilo sa načítať sklad (${fileName}).\nNebude možné pridávať položky a vytvoriť dokument.`,
      );
    });
}

function initEditor(
  idParam,
  draftParam,
  fromParam,
  defaultCompanyId,
  fromZpParam,
  typeParam,
) {
  if (idParam) {
    currentSavedId = idParam;
    const displayId = getDisplayId(idParam);
    if (displayId.includes("PP")) docType = "PP";
    else if (displayId.includes("ZP")) docType = "ZP";
    else docType = "CP";
    document.getElementById("pageTitle").innerHTML =
      `Editor: ${displayId} <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    loadSavedDocument(currentSavedId);
  } else if (fromZpParam) {
    docType = "VF";
    parentZpDocument = fromZpParam;
    const displayZp = getDisplayId(fromZpParam);
    document.getElementById("pageTitle").innerHTML =
      `Nová vyúčtovacia faktúra (zo ${displayZp}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    fetch(`/api/documents/${fromZpParam}`)
      .then((res) => res.json())
      .then((zpDoc) => {
        let zpSum = 0;
        if (zpDoc && zpDoc.summary && zpDoc.summary.grandTotal) {
          let val = zpDoc.summary.grandTotal;
          if (typeof val === "object") val = val["#text"] || 0;
          zpSum =
            parseFloat(
              String(val)
                .replace(/[^\d.,-]/g, "")
                .replace(",", "."),
            ) || 0;
        }
        advancePaymentAmount = zpSum;

        if (zpDoc.parentDocument) {
          loadSavedDocument(zpDoc.parentDocument, true);
          // NOVÉ: Po načítaní z CP (cez ZP) prepíšeme dátumy pre VF
          setTimeout(() => {
            setDefaultDates(
              document.getElementById("companySelect").value,
              "VF",
            );
          }, 150);
        } else {
          document.getElementById("companySelect").value =
            zpDoc.companyId || defaultCompanyId;
          document.getElementById("clientSelect").value = zpDoc.clientId || "";
          currentCompanySnapshot = zpDoc.companySnapshot || null;
          currentClientSnapshot = zpDoc.clientSnapshot || null;
          updatePreviewsFromData();

          document.getElementById("itemsBody").innerHTML = "";
          let zpItems = [];
          if (zpDoc.items && zpDoc.items.item) {
            zpItems = zpDoc.items.item;
            if (!Array.isArray(zpItems)) zpItems = [zpItems];
          }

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
          } else {
            addRow();
            addRow();
            addRow();
          }
          calculateTotals();
          setDefaultDates(zpDoc.companyId || defaultCompanyId, "VF");
        }
      });
  } else if (fromParam) {
    docType = "PP";
    parentZpDocument = fromParam;
    const displayFrom = getDisplayId(fromParam);
    document.getElementById("pageTitle").innerHTML =
      `Nová faktúra (z ${displayFrom}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;

    loadSavedDocument(fromParam, true);
    // NOVÉ: Po načítaní z CP prepíšeme dátumy pre novú PP
    setTimeout(() => {
      setDefaultDates(document.getElementById("companySelect").value, "PP");
    }, 150);
  } else if (
    draftParam &&
    draftParam !== "null" &&
    draftParam !== "undefined" &&
    draftParam !== "NaN"
  ) {
    currentDraftNum = draftParam;

    let prefix = "draft_cp_";
    let typeLabel = "CP";
    if (typeParam === "ZP") {
      prefix = "draft_zp_";
      typeLabel = "ZP";
      docType = "ZP";
    } else if (typeParam === "PP" || typeParam === "VF") {
      prefix = "draft_pp_";
      typeLabel = "PP";
      docType = "PP";
    } else {
      docType = "CP";
    }

    const draftExists = localStorage.getItem(prefix + currentDraftNum);
    if (!draftExists) {
      alert("Tento rozpracovaný dokument sa už v pamäti nenachádza.");
      window.location.href = "/dashboard.html";
      return;
    }
    document.getElementById("pageTitle").innerHTML =
      `Editor: Rozpracovaná ${typeLabel}${currentDraftNum} <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    loadDraft();
  } else {
    setDefaultDates(defaultCompanyId, typeParam || "CP");

    if (typeParam === "PP" || typeParam === "VF") {
      docType = "PP";
      let nextNum = parseInt(localStorage.getItem("next_draft_pp") || "1");
      if (isNaN(nextNum)) nextNum = 1;
      currentDraftNum = nextNum;
      document.getElementById("pageTitle").innerHTML =
        `Nová faktúra (PP${currentDraftNum}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      addRow();
      addRow();
      addRow();
      if (defaultCompanyId)
        document.getElementById("companySelect").value = defaultCompanyId;
      updatePreviewsFromData();
    } else if (typeParam === "ZP") {
      docType = "ZP";
      let nextNum = parseInt(localStorage.getItem("next_draft_zp") || "1");
      if (isNaN(nextNum)) nextNum = 1;
      currentDraftNum = nextNum;
      document.getElementById("pageTitle").innerHTML =
        `Nová zálohová faktúra (ZP${currentDraftNum}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      addRow();
      addRow();
      addRow();
      if (defaultCompanyId)
        document.getElementById("companySelect").value = defaultCompanyId;
      updatePreviewsFromData();
    } else {
      let nextNum = parseInt(localStorage.getItem("next_draft_num") || "1");
      if (isNaN(nextNum)) nextNum = 1;
      currentDraftNum = nextNum;
      document.getElementById("pageTitle").innerHTML =
        `Nová cenová ponuka (CP${currentDraftNum}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      loadDraft(defaultCompanyId);
    }
  }

  const finalRecipientContainer = document.getElementById(
    "finalRecipientContainer",
  );
  if (docType !== "CP") {
    finalRecipientContainer.style.display = "flex";
  } else {
    finalRecipientContainer.style.display = "none";
  }

  const cId = document.getElementById("companySelect").value;
  filterClientsForCompany(cId);
}

function createInvoiceFromCP() {
  if (!currentSavedId) {
    alert("Najprv musíte uložiť cenovú ponuku!");
    return;
  }
  window.location.href = `/quotation.html?from=${currentSavedId}`;
}

function createSettlementInvoice() {
  if (!currentSavedId) return;
  window.location.href = `/quotation.html?from_zp=${currentSavedId}`;
}

function discardDraft() {
  const msg = currentSavedId
    ? "Toto je už uložený dokument. Naozaj ho chcete opustiť bez uloženia zmien?"
    : "Naozaj chcete natrvalo zahodiť túto rozpracovanú ponuku?";
  if (confirm(msg)) {
    if (!currentSavedId) {
      let prefix = "draft_cp_";
      if (docType === "ZP") prefix = "draft_zp_";
      else if (docType === "PP" || docType === "VF") prefix = "draft_pp_";
      localStorage.removeItem(prefix + currentDraftNum);
    }
    window.location.href = "/dashboard.html";
  }
}
