// navbar.js

let globalAdminUnlockTimer = null;
let expenseAutoSyncTimer = null;
let expenseAutoSyncInFlight = false;

document.addEventListener("DOMContentLoaded", () => {
  window.globalCompanyReady = initializeGlobalCompanySwitcher();
  renderGlobalDrafts();
  renderUserMenu();
  void startConnectedExpenseSync();

  fetch("/api/settings").then(res => res.json()).then(settings => {
    const topNav = document.getElementById("mainTopNav") || document.querySelector(".top-nav");
    if (topNav && settings.topBarColor) {
        topNav.style.backgroundColor = settings.topBarColor;
    }
  });
});

async function startConnectedExpenseSync() {
  try {
    const statusResponse = await fetch("/api/auth/status");
    if (!statusResponse.ok) return;
    const status = await statusResponse.json();
    if (!status.loggedIn) return;

    const runSync = async () => {
      if (expenseAutoSyncInFlight) return;
      expenseAutoSyncInFlight = true;
      try {
        const currentStatus = await fetch("/api/auth/status");
        if (currentStatus.status === 401 || currentStatus.status === 403) {
          clearInterval(expenseAutoSyncTimer);
          expenseAutoSyncTimer = null;
          return false;
        }
        if (!currentStatus.ok) return true;
        if (!(await currentStatus.json()).loggedIn) {
          clearInterval(expenseAutoSyncTimer);
          expenseAutoSyncTimer = null;
          return false;
        }
        const response = await fetch("/api/expenses/auto-sync", { method: "POST" });
        const result = await response.json();
        if (!response.ok) {
          console.error("Automatická synchronizácia nákladov zlyhala", result);
        }
        return true;
      } catch (error) {
        console.error("Automatická synchronizácia nákladov zlyhala", error);
        return true;
      } finally {
        expenseAutoSyncInFlight = false;
      }
    };

    if (!(await runSync())) return;
    if (!expenseAutoSyncTimer) {
      expenseAutoSyncTimer = setInterval(() => void runSync(), 10 * 60 * 1000);
    }
  } catch (error) {
    console.error("Automatickú synchronizáciu nákladov sa nepodarilo spustiť", error);
  }
}

function initializeGlobalCompanySwitcher() {
  const topNav = document.querySelector(".top-nav");
  if (!topNav) return Promise.resolve();

  let select = topNav.querySelector("#globalCompanySelect");
  if (!select) {
    const switcher = document.createElement("div");
    switcher.className = "global-company-switcher";
    switcher.innerHTML = `
      <label for="globalCompanySelect">Firma:</label>
      <select id="globalCompanySelect" aria-label="Aktívna firma">
        <option value="">Načítavam firmy...</option>
      </select>
    `;
    const links = topNav.querySelector(".top-nav-links");
    topNav.insertBefore(switcher, links || null);
    select = switcher.querySelector("select");
  }

  if (select.dataset.companySelectorManaged === "true") return Promise.resolve();

  if (!select.dataset.companyChangeBound) {
    select.addEventListener("change", () => {
      localStorage.setItem("activeCompanyId", select.value);
      window.dispatchEvent(new CustomEvent("global-company-change", {
        detail: { companyId: select.value },
      }));
    });
    select.dataset.companyChangeBound = "true";
  }

  window.addEventListener("global-admin-mode-change", () => {
    void refreshGlobalCompanySwitcher(select);
  });

  return Promise.all([
    fetch("/api/companies"),
    fetch("/api/settings"),
  ]).then(async ([companiesResponse, settingsResponse]) => {
    if (!companiesResponse.ok || !settingsResponse.ok) {
      throw new Error("Nepodarilo sa načítať údaje o firmách.");
    }

    const [companies, settings] = await Promise.all([
      companiesResponse.json(),
      settingsResponse.json(),
    ]);
    if (!Array.isArray(companies)) throw new Error("Zoznam firiem nemá správny formát.");

    select.replaceChildren(new Option(
      companies.length ? "-- Vyberte firmu --" : "Nie je priradená žiadna firma",
      "",
    ));
    companies.forEach((company) => {
      select.add(new Option(company.name, String(company.id)));
    });

    const isAvailable = (id) => companies.some((company) => String(company.id) === String(id));
    const savedId = localStorage.getItem("activeCompanyId");
    const initialId = [savedId, settings.defaultCompanyId, settings.activeCompanyId]
      .find((id) => id && isAvailable(id))
      || (companies.length ? String(companies[0].id) : "");
    select.value = initialId;
    if (initialId) localStorage.setItem("activeCompanyId", initialId);
  }).catch((error) => {
    console.error("Nepodarilo sa načítať firmy do horného menu", error);
    select.replaceChildren(new Option("Firmy sa nepodarilo načítať", ""));
  });
}

async function refreshGlobalCompanySwitcher(select) {
  try {
    const [companiesResponse, settingsResponse] = await Promise.all([
      fetch("/api/companies"),
      fetch("/api/settings"),
    ]);
    if (!companiesResponse.ok || !settingsResponse.ok) return;
    const [companies, settings] = await Promise.all([
      companiesResponse.json(),
      settingsResponse.json(),
    ]);
    if (!Array.isArray(companies)) return;

    const previousId = select.value;
    select.replaceChildren(new Option(
      companies.length ? "-- Vyberte firmu --" : "Nie je priradená žiadna firma",
      "",
    ));
    companies.forEach((company) => select.add(new Option(company.name, String(company.id))));
    const isAvailable = (id) => companies.some((company) => String(company.id) === String(id));
    const companyId = isAvailable(previousId)
      ? previousId
      : [settings.defaultCompanyId, settings.activeCompanyId]
        .find((id) => id && isAvailable(id))
        || (companies.length ? String(companies[0].id) : "");
    select.value = companyId;
    if (companyId) localStorage.setItem("activeCompanyId", companyId);
    if (companyId !== previousId) {
      window.dispatchEvent(new CustomEvent("global-company-change", {
        detail: { companyId },
      }));
    }
  } catch (error) {
    console.error("Nepodarilo sa obnoviť zoznam firiem", error);
  }
}

function renderGlobalDrafts() {
  const navLinks = document.querySelector(".top-nav-links") || document.getElementById("topNavLinks");
  if (!navLinks) return;

  const oldMenu = document.getElementById("globalDraftsMenu");
  if (oldMenu) oldMenu.remove();

  const draftKeys = Object.keys(localStorage).filter(
    (k) => (k.startsWith("draft_cp_")
      || k.startsWith("draft_zp_")
      || k.startsWith("draft_pp_")
      || k.startsWith("draft_expense_"))
      && !k.includes("null")
      && !k.includes("undefined")
      && !k.includes("NaN")
  );
  if (draftKeys.length === 0) return;

  const container = document.createElement("div");
  container.id = "globalDraftsMenu";
  container.className = "nav-dropdown";
  const menuButton = document.createElement("span");
  menuButton.className = "nav-dropdown-btn";
  menuButton.textContent = `📝 Rozpracované (${draftKeys.length}) ▼`;
  const content = document.createElement("div");
  content.className = "nav-dropdown-content";

  draftKeys.sort().reverse().forEach((key) => {
    const isExpenseDraft = key.startsWith("draft_expense_");
    const type = key.startsWith("draft_zp_") ? "ZP" : key.startsWith("draft_pp_") ? "PP" : "CP";
    const prefix = type === "ZP" ? "draft_zp_" : type === "PP" ? "draft_pp_" : "draft_cp_";
    const num = isExpenseDraft ? "" : key.slice(prefix.length);
    let draft = {};
    try {
      const savedDraft = JSON.parse(localStorage.getItem(key));
      if (savedDraft && typeof savedDraft === "object" && !Array.isArray(savedDraft)) draft = savedDraft;
      else throw new TypeError("Obsah konceptu nemá správny formát.");
    } catch (error) {
      console.error(`Nepodarilo sa načítať rozpracovaný doklad ${key}.`, error);
    }

    const item = document.createElement("div");
    item.className = "draft-menu-item";
    const link = document.createElement("a");
    const typeLabel = isExpenseDraft ? "Prijatá faktúra" : type === "CP" ? "CP" : type === "ZP" ? "ZP" : "FA";
    if (isExpenseDraft) {
      link.href = `/dashboard.html?${new URLSearchParams({
        expenseDraft: key,
        tab: "expenses",
        companyId: String(draft.companyId || ""),
      })}`;
    } else {
      link.href = `/quotation.html?${new URLSearchParams({ draft: num, type })}`;
    }
    const title = document.createElement("strong");
    title.textContent = isExpenseDraft
      ? `${draft.payload?.supplier?.name || draft.payload?.name || "Nová faktúra"}`
      : `${typeLabel} #${num}`;
    const details = document.createElement("span");
    details.className = "draft-menu-details";
    if (isExpenseDraft) {
      const invoiceNumber = draft.payload?.supplierInvoiceNumber;
      details.textContent = [
        typeLabel,
        invoiceNumber ? `č. ${invoiceNumber}` : "",
        draft.companyName || "",
      ].filter(Boolean).join(" · ");
    } else {
      const itemCount = Array.isArray(draft.items)
        ? draft.items.filter((entry) => typeof entry?.desc === "string" && entry.desc.trim()).length
        : 0;
      details.textContent = `${itemCount} položiek${draft.issueDate ? ` · ${draft.issueDate}` : ""}`;
    }
    link.append(title, details);

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "draft-delete-button";
    deleteButton.textContent = "×";
    const protectedSubmission = isExpenseDraft
      && Boolean(draft.remoteId || draft.submissionUncertain);
    deleteButton.disabled = protectedSubmission;
    deleteButton.title = protectedSubmission
      ? "Odoslanie faktúry treba najskôr bezpečne dokončiť alebo overiť vo Fakturuj.si."
      : `Vymazať rozpracovaný doklad ${isExpenseDraft ? title.textContent : `${typeLabel} #${num}`}`;
    deleteButton.setAttribute("aria-label", deleteButton.title);
    deleteButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (protectedSubmission) return;
      if (!window.confirm(`Naozaj chcete vymazať rozpracovaný doklad ${isExpenseDraft ? title.textContent : `${typeLabel} #${num}`}?`)) return;
      try {
        localStorage.removeItem(key);
        renderGlobalDrafts();
      } catch (error) {
        console.error(`Nepodarilo sa vymazať rozpracovaný doklad ${key}.`, error);
        window.alert("Rozpracovaný doklad sa nepodarilo vymazať.");
      }
    });

    item.append(link, deleteButton);
    content.appendChild(item);
  });

  container.append(menuButton, content);
  const userMenu = document.getElementById("userMenuContainer");
  const userMenuEntry = userMenu?.parentElement;
  if (userMenuEntry?.parentElement === navLinks) {
      navLinks.insertBefore(container, userMenuEntry);
  } else {
      navLinks.appendChild(container);
  }
}

async function loadNextDocumentNumbers(dialog) {
  const companyId = dialog.querySelector("#numberingCompany").value;
  const status = dialog.querySelector("#numberingStatus");
  const body = dialog.querySelector("#numberingResults");
  const refreshButton = dialog.querySelector("#refreshNumberingBtn");
  if (!companyId) {
    status.textContent = "Vyberte firmu.";
    body.replaceChildren();
    return;
  }

  dialog.numberingRequestId = (dialog.numberingRequestId || 0) + 1;
  const requestId = dialog.numberingRequestId;
  refreshButton.disabled = true;
  status.textContent = "Počítam nasledujúce čísla...";
  body.replaceChildren();
  try {
    const response = await fetch(`/api/documents/numbering/next?companyId=${encodeURIComponent(companyId)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Číslovanie sa nepodarilo načítať.");
    if (dialog.numberingRequestId !== requestId) return;

    for (const numbering of data.rows) {
      const row = document.createElement("tr");
      for (const value of [numbering.label, numbering.year, numbering.nextNumber]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        cell.style.padding = "9px";
        cell.style.borderBottom = "1px solid #ddd";
        row.append(cell);
      }
      body.append(row);
    }
    status.textContent = `Firma: ${data.companyName}. Aktívny účtovný rok ${data.accountingYear}.`;
  } catch (error) {
    if (dialog.numberingRequestId === requestId) status.textContent = error.message;
  } finally {
    if (dialog.numberingRequestId === requestId) refreshButton.disabled = false;
  }
}

async function openNextDocumentNumbersDialog() {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-labelledby", "numberingDialogTitle");
  dialog.style.cssText = "width:min(760px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;border:0;border-radius:10px;padding:24px;box-shadow:0 8px 32px #0004;";
  dialog.innerHTML = `
    <h2 id="numberingDialogTitle" style="margin-top:0;">Nasledujúce poradové čísla</h2>
    <p style="color:#555;">Návrh vychádza z lokálnych dokladov, archívov a rezervovaného čítača. Nečíta ani nemení číslovanie vo Fakturuj.si; pred synchronizáciou ho tam nastavte podľa potreby.</p>
    <label for="numberingCompany" style="display:block;margin:16px 0 6px;font-weight:600;">Firma</label>
    <select id="numberingCompany" style="width:100%;padding:9px;border:1px solid #bbb;border-radius:4px;"></select>
    <div id="numberingStatus" role="status" aria-live="polite" style="margin:12px 0;"></div>
    <div style="overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;text-align:left;">
        <thead><tr><th style="padding:9px;border-bottom:1px solid #ddd;">Typ dokladu</th><th style="padding:9px;border-bottom:1px solid #ddd;">Rok</th><th style="padding:9px;border-bottom:1px solid #ddd;">Nasledujúce číslo</th></tr></thead>
        <tbody id="numberingResults"></tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px;">
      <button id="refreshNumberingBtn" type="button" style="padding:8px 12px;cursor:pointer;">Aktualizovať</button>
      <button id="closeNumberingBtn" class="button-danger" type="button" style="padding:8px 12px;">Zavrieť</button>
    </div>
  `;
  document.body.appendChild(dialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.querySelector("#closeNumberingBtn").addEventListener("click", () => dialog.close());
  dialog.querySelector("#refreshNumberingBtn").addEventListener("click", () => {
    void loadNextDocumentNumbers(dialog);
  });
  dialog.querySelector("#numberingCompany").addEventListener("change", () => {
    void loadNextDocumentNumbers(dialog);
  });
  dialog.showModal();

  const status = dialog.querySelector("#numberingStatus");
  try {
    const response = await fetch("/api/companies");
    const companies = await response.json();
    if (!response.ok) throw new Error(companies.error || "Zoznam firiem sa nepodarilo načítať.");
    const select = dialog.querySelector("#numberingCompany");
    for (const company of companies) select.add(new Option(company.name, company.id));
    if (companies.length === 0) {
      status.textContent = "K vášmu účtu nie je priradená žiadna firma.";
      return;
    }
    await loadNextDocumentNumbers(dialog);
  } catch (error) {
    status.textContent = error.message;
  }
}

async function renderUserMenu() {
  const navLinks = document.querySelector(".top-nav-links") || document.getElementById("topNavLinks");
  if (!navLinks) return;

  if (document.getElementById("userMenuContainer")) return;

  try {
    const res = await fetch("/api/auth/status");
    const data = await res.json();
    
    if (data.loggedIn && data.user) {
      const user = data.user;
      const displayName = `${user.name} ${user.nickname ? "(" + user.nickname + ")" : ""}`;
      
      const adminUnlockedUntil = Number(data.adminUnlockedUntil) || 0;
      const isAdmin = adminUnlockedUntil > Date.now();
      const canAccessBackups = user.isAdmin === true || isAdmin;
      const btnBg = isAdmin ? "#ffc107" : "#ffffff";
      const btnColor = isAdmin ? "#000000" : "#333333";
      const icon = isAdmin ? "🔓" : "🔐";

      const menuHtml = `
        <div style="display: flex; align-items: center; gap: 15px; white-space: nowrap;">
            <button id="globalAdminBtn" style="padding: 8px 12px; font-size: 13px; border: none; border-radius: 4px; cursor: pointer; font-weight: bold; background-color: ${btnBg}; color: ${btnColor}; box-shadow: 0 1px 3px rgba(0,0,0,0.2);" onclick="toggleGlobalAdmin()">
                ${icon} Lock / Unlock
            </button>
            <button id="documentNumberingBtn" type="button" style="padding: 8px 8px; font-size: 12px; border: none; border-radius: 4px; cursor: pointer; font-weight: bold; background-color: #ffffff; color: #333333; box-shadow: 0 1px 3px rgba(0,0,0,0.2);">
                🔢 Číslovanie
            </button>
            <div class="user-menu-container" id="userMenuContainer" style="position: relative; display: inline-block;">
              <button class="user-menu-btn" id="userMenuBtn" style="background: none; border: none; color: white; font-weight: bold; cursor: pointer; font-size: 14px;">👤 ${displayName} ▼</button>
              <div class="user-menu-content" style="display: none; position: absolute; right: 0; background-color: #f9f9f9; min-width: 200px; box-shadow: 0px 8px 16px 0px rgba(0,0,0,0.2); z-index: 1000; border-radius: 4px; overflow: hidden; top: 100%;">
                <a id="backupMenuLink" data-admin-account="${user.isAdmin === true ? "true" : "false"}" href="/backup.html" style="color: black; padding: 12px 16px; text-decoration: none; display: ${canAccessBackups ? "block" : "none"}; font-size: 14px;">🗄️ Záloha / Obnovenie</a>
                <a href="/dashboard.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏠 Dashboard</a>
                <a href="/companies.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏢 Moje firmy</a>
                <a href="/clients.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">👥 Klienti / Dodávatelia</a>
                <a href="/sklad.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">📦 Sklad / Cenník</a>
                <a href="/help.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">❔ Pomoc</a>
                <a href="/settings.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">⚙️ Nastavenia</a>
                <a href="/index.html" onclick="logoutAndClear(event)" style="color: #dc3545; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px; border-top: 1px solid #eee;">🚪 Odhlásiť sa</a>
              </div>
            </div>
        </div>
      `;

      const tempDiv = document.createElement("div");
      tempDiv.innerHTML = menuHtml;
      const menuElement = tempDiv.firstElementChild;

      const userMenuContainer = menuElement.querySelector(".user-menu-container");
      userMenuContainer.onmouseenter = () => userMenuContainer.querySelector(".user-menu-content").style.display = "block";
      userMenuContainer.onmouseleave = () => userMenuContainer.querySelector(".user-menu-content").style.display = "none";

      navLinks.appendChild(menuElement);
      menuElement.querySelector("#documentNumberingBtn").addEventListener("click", () => {
        void openNextDocumentNumbersDialog();
      });
      setGlobalAdminMode(isAdmin, adminUnlockedUntil);
    }
  } catch (e) {
    console.error("Nepodarilo sa načítať stav prihlásenia pre menu", e);
  }
}

function requestAdminCredentials() {
    return new Promise((resolve) => {
        const dialog = document.createElement("dialog");
        dialog.className = "admin-credentials-dialog";
        dialog.setAttribute("aria-labelledby", "adminCredentialsTitle");
        dialog.innerHTML = `
          <form class="admin-credentials-form">
            <h2 id="adminCredentialsTitle">Overenie administrátorských údajov</h2>
            <p>Prihlasovacie údaje sa overia bez prepnutia používateľa.</p>
            <label for="adminCredentialsUsername">Administrátorské prihlasovacie meno</label>
            <input id="adminCredentialsUsername" name="username" type="password" autocomplete="username" autocapitalize="off" spellcheck="false" required>
            <label for="adminCredentialsPassword">Administrátorské heslo</label>
            <input id="adminCredentialsPassword" name="password" type="password" autocomplete="current-password" required>
            <div class="admin-credentials-actions">
              <button type="button" class="admin-credentials-cancel">Zrušiť</button>
              <button type="submit" class="admin-credentials-submit">Overiť</button>
            </div>
          </form>
        `;

        const form = dialog.querySelector("form");
        const usernameInput = dialog.querySelector("#adminCredentialsUsername");
        const passwordInput = dialog.querySelector("#adminCredentialsPassword");
        let isResolved = false;
        const finish = (credentials) => {
            if (isResolved) return;
            isResolved = true;
            if (dialog.open) dialog.close();
            dialog.remove();
            resolve(credentials);
        };

        form.addEventListener("submit", (event) => {
            event.preventDefault();
            if (!form.reportValidity()) return;
            finish({ username: usernameInput.value, password: passwordInput.value });
        });
        dialog.querySelector(".admin-credentials-cancel")
            .addEventListener("click", () => finish(null));
        dialog.addEventListener("cancel", (event) => {
            event.preventDefault();
            finish(null);
        });
        dialog.addEventListener("close", () => finish(null));

        document.body.appendChild(dialog);
        dialog.showModal();
        usernameInput.focus();
    });
}

async function toggleGlobalAdmin() {
    const btn = document.getElementById("globalAdminBtn");
    const expiresAt = Number(sessionStorage.getItem("adminUnlockedUntil")) || 0;
    
    if (expiresAt > Date.now()) {
        try {
            const response = await fetch("/api/auth/lock-admin", { method: "POST" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            setGlobalAdminMode(false, null, true);
        } catch (error) {
            alert(`Administrátorský režim sa nepodarilo zamknúť: ${error.message}`);
        }
    } else {
        const credentials = await requestAdminCredentials();
        if (!credentials) return;
        let res;
        try {
            res = await fetch("/api/auth/verify-admin", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(credentials),
            });
        } catch (error) {
            alert(`Server nie je dostupný na overenie administrátorských údajov: ${error.message}`);
            return;
        }

        let data;
        try {
            data = await res.json();
        } catch {
            alert(`Server vrátil neplatnú odpoveď pri overení administrátorských údajov (HTTP ${res.status}).`);
            return;
        }
        if (!res.ok || !data.success) {
            alert(data.message || data.error || `Overenie administrátorských údajov zlyhalo (HTTP ${res.status}).`);
            return;
        }

        setGlobalAdminMode(true, data.expiresAt, true);
    }
}

function setGlobalAdminMode(isAdminUnlocked, expiresAt = null, reloadDocument = false) {
    if (globalAdminUnlockTimer) clearTimeout(globalAdminUnlockTimer);
    if (isAdminUnlocked && Number(expiresAt) > Date.now()) {
        sessionStorage.setItem("adminUnlockedUntil", String(expiresAt));
        globalAdminUnlockTimer = setTimeout(() => {
            setGlobalAdminMode(false, null, true);
        }, Number(expiresAt) - Date.now());
    } else if (!isAdminUnlocked) {
        sessionStorage.removeItem("adminPwd");
        sessionStorage.removeItem("adminUnlockedUntil");
        isAdminUnlocked = false;
    }

    const btn = document.getElementById("globalAdminBtn");
    if (btn) {
        btn.innerHTML = isAdminUnlocked ? "🔓 Lock / Unlock" : "🔐 Lock / Unlock";
        btn.style.backgroundColor = isAdminUnlocked ? "#ffc107" : "#ffffff";
        btn.style.color = isAdminUnlocked ? "#000000" : "#333333";
    }
    refreshGlobalAdminUi(isAdminUnlocked, reloadDocument);
}

window.setGlobalAdminMode = setGlobalAdminMode;

async function logoutAndClear(event) {
    event.preventDefault();
    try {
        const response = await fetch("/api/auth/logout", { method: "POST" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
        console.error("Serverové odhlásenie sa nepodarilo", error);
    } finally {
        localStorage.clear();
        sessionStorage.clear();
        window.location.href = "/index.html";
    }
}

function refreshGlobalAdminUi(
    isAdminUnlocked = Number(sessionStorage.getItem("adminUnlockedUntil")) > Date.now(),
    reloadDocument = false,
) {
    const backupMenuLink = document.getElementById("backupMenuLink");
    if (backupMenuLink) {
        backupMenuLink.style.display = backupMenuLink.dataset.adminAccount === "true" || isAdminUnlocked
            ? "block"
            : "none";
    }
    const adminActions = document.getElementById("adminActions");
    if (adminActions) adminActions.style.display = isAdminUnlocked ? "flex" : "none";
    window.dispatchEvent(new CustomEvent("global-admin-mode-change", {
        detail: { unlocked: isAdminUnlocked },
    }));
    if (typeof renderTable === "function") renderTable();

    const hasSavedDocument = new URLSearchParams(window.location.search).has("id");
    if (reloadDocument && window.location.pathname.endsWith("/quotation.html") && hasSavedDocument) {
        window.location.reload();
    }
}