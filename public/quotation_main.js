// quotation_main.js

// --- GLOBÁLNE PREMENNÉ ---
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

// --- SPUSTENIE STRÁNKY ---
window.onload = () => {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const draftParam = urlParams.get("draft");
    const idParam = urlParams.get("id");
    const fromParam = urlParams.get("from");
    const fromZpParam = urlParams.get("from_zp");
    const typeParam = urlParams.get("type");
    const urlCompanyId = urlParams.get("companyId");

    document.getElementById("issueDate").valueAsDate = new Date();
    document.getElementById("deliveryDate").valueAsDate = new Date();
    loadSklad();

    Promise.all([
      fetch("/api/companies").then((res) => res.json()),
      fetch("/api/clients").then((res) => res.json()),
      fetch("/api/documents").then((res) => res.json()),
    ])
      .then(([companies, clients, docs]) => {
        allCompanies = companies;
        allClients = clients;
        allDocsForCheck = docs;
        renderList("company", allCompanies);
        renderList("client", allClients);

        fetch("/api/settings")
          .then((res) => res.json())
          .then((settings) => {
            appSettings = settings;
            customTextGlobal = settings.customText || "";

            const isInvoice =
              typeParam === "PP" ||
              typeParam === "ZP" ||
              typeParam === "VF" ||
              fromParam ||
              fromZpParam ||
              (idParam && (idParam.includes("PP") || idParam.includes("ZP"))) ||
              docType === "PP" ||
              docType === "ZP" ||
              docType === "VF";
            const daysToAdd = isInvoice
              ? settings.faDueDays || 15
              : settings.cpValidityDays || 15;
            const nextDate = new Date();
            nextDate.setDate(nextDate.getDate() + daysToAdd);
            document.getElementById("validUntil").valueAsDate = nextDate;

            if (settings.logoBase64) {
              document.getElementById("p-logo").src = settings.logoBase64;
              document.getElementById("p-logo").style.display = "block";
            }

            const activeComp =
              urlCompanyId ||
              settings.activeCompanyId ||
              settings.defaultCompanyId;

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
            initEditor(
              idParam,
              draftParam,
              fromParam,
              urlCompanyId || "",
              fromZpParam,
              typeParam,
            );
          });
      })
      .catch((err) => alert("Chyba pri načítavaní dát zo servera."));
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
        } else {
          alert("Zálohová faktúra neobsahuje odkaz na pôvodnú ponuku.");
          addRow();
          addRow();
          addRow();
          calculateTotals();
        }
      });
  } else if (fromParam) {
    docType = "PP";
    parentZpDocument = fromParam; // Zapamätáme si, že táto faktúra patrí k tejto CP
    const displayFrom = getDisplayId(fromParam);
    document.getElementById("pageTitle").innerHTML =
      `Nová faktúra (z ${displayFrom}) <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    loadSavedDocument(fromParam, true);
  } else if (
    draftParam &&
    draftParam !== "null" &&
    draftParam !== "undefined"
  ) {
    currentDraftNum = draftParam;
    const draftExists = localStorage.getItem("draft_cp_" + currentDraftNum);
    if (!draftExists) {
      alert(
        "Tento rozpracovaný dokument sa už v pamäti nenachádza. Vytváram novú ponuku.",
      );
      window.location.href = "/quotation.html";
      return;
    }
    document.getElementById("pageTitle").innerHTML =
      `Editor: Rozpracovaná CP${currentDraftNum} <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
    loadDraft();
  } else {
    if (typeParam === "PP") {
      docType = "PP";
      document.getElementById("pageTitle").innerHTML =
        `Nová faktúra <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      addRow();
      addRow();
      addRow();
      if (defaultCompanyId)
        document.getElementById("companySelect").value = defaultCompanyId;
      updatePreviewsFromData();
    } else if (typeParam === "VF") {
      docType = "VF";
      document.getElementById("pageTitle").innerHTML =
        `Nová vyúčtovacia faktúra <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      addRow();
      addRow();
      addRow();
      if (defaultCompanyId)
        document.getElementById("companySelect").value = defaultCompanyId;
      updatePreviewsFromData();
    } else if (typeParam === "ZP") {
      docType = "ZP";
      document.getElementById("pageTitle").innerHTML =
        `Nová zálohová faktúra <span id="autosaveMsg" class="autosave-badge">Uložené</span>`;
      addRow();
      addRow();
      addRow();
      if (defaultCompanyId)
        document.getElementById("companySelect").value = defaultCompanyId;
      updatePreviewsFromData();
    } else {
      let nextNum = parseInt(localStorage.getItem("next_draft_num") || "1");
      currentDraftNum = nextNum;
      // ODSTRÁNENÉ: localStorage.setItem("next_draft_num", nextNum + 1);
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
    if (!currentSavedId) localStorage.removeItem("draft_cp_" + currentDraftNum);
    window.location.href = "/dashboard.html";
  }
}
