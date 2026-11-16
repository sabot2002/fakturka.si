// navbar.js

document.addEventListener("DOMContentLoaded", () => {
  renderGlobalDrafts();
  renderUserMenu();
});

async function renderGlobalDrafts() {
  const navLinks =
    document.querySelector(".top-nav-links") ||
    document.getElementById("topNavLinks");
  if (!navLinks) return;

  const oldMenu = document.getElementById("globalDraftsMenu");
  if (oldMenu) oldMenu.remove();

  const draftKeys = Object.keys(localStorage).filter(
    (k) =>
      (k.startsWith("draft_cp_") ||
        k.startsWith("draft_zp_") ||
        k.startsWith("draft_pp_")) &&
      !k.includes("null") &&
      !k.includes("undefined") &&
      !k.includes("NaN"),
  );

  if (draftKeys.length === 0) return;

  let companies = [];
  let clients = [];
  try {
    const [compRes, cliRes] = await Promise.all([
      fetch("/api/companies").then((r) => r.json()),
      fetch("/api/clients").then((r) => r.json()),
    ]);
    companies = compRes;
    clients = cliRes;
  } catch (e) {
    console.error("Nepodarilo sa načítať dáta pre menu", e);
  }

  let draftLinksHtml = "";

  draftKeys.sort((a, b) => {
    return b.localeCompare(a);
  });

  draftKeys.forEach((key) => {
    const parts = key.split("_");
    const typeStr = parts[1].toUpperCase();
    const draftNum = parts[2];

    const draftData = JSON.parse(localStorage.getItem(key));

    const comp = companies.find(
      (c) => String(c.id) === String(draftData.companyId),
    );
    const cli = clients.find(
      (c) => String(c.id) === String(draftData.clientId),
    );

    const compName = comp ? comp.name : "Nevybraná firma";
    const cliName = cli ? cli.name : "Nevybraný zákazník";

    draftLinksHtml += `
      <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #eee; padding: 5px 15px;">
        <a href="/quotation.html?type=${typeStr}&draft=${draftNum}" style="color: #333; text-decoration: none; font-size: 13px; white-space: nowrap; flex-grow: 1;">
          <strong style="color: #0056b3;">${typeStr}${draftNum}</strong> - ${compName} - ${cliName}
        </a>
        <button onclick="deleteDraftFromMenu('${key}')" style="background: none; border: none; color: #dc3545; cursor: pointer; font-weight: bold; font-size: 16px; padding: 0 5px;" title="Zahodiť koncept">×</button>
      </div>
    `;
  });

  const menuHtml = `
    <div class="nav-dropdown" id="globalDraftsMenu" style="position: relative; display: inline-block; margin-right: 15px;">
      <a href="#" class="nav-dropdown-btn" style="color: #ff6b6b; font-weight: bold; text-decoration: none;">⚠️ Rozpracované (${draftKeys.length}) ▼</a>
      <div class="nav-dropdown-content" style="display: none; position: absolute; background: white; min-width: 300px; box-shadow: 0 8px 16px rgba(0,0,0,0.2); z-index: 1000; right: 0; border-radius: 4px; margin-top: 5px; max-height: 400px; overflow-y: auto;">
        ${draftLinksHtml}
      </div>
    </div>
  `;

  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = menuHtml;
  const menuElement = tempDiv.firstElementChild;
  // Vložíme pred user menu, ak existuje, inak na koniec
  const userMenu = document.getElementById("userMenuContainer");
  if (userMenu) {
      navLinks.insertBefore(menuElement, userMenu);
  } else {
      navLinks.appendChild(menuElement);
  }

  menuElement.onmouseenter = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display = "block");
  menuElement.onmouseleave = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display = "none");
}

function deleteDraftFromMenu(key) {
  if (confirm("Naozaj chcete natrvalo zahodiť tento rozpracovaný dokument?")) {
    localStorage.removeItem(key);
    renderGlobalDrafts();
  }
}

// UPRAVENÉ: Menu s používateľom obsahuje všetky odkazy
async function renderUserMenu() {
  const navLinks =
    document.querySelector(".top-nav-links") ||
    document.getElementById("topNavLinks");
  if (!navLinks) return;

  // Ak už menu existuje, nič nerobíme
  if (document.getElementById("userMenuContainer")) return;

  try {
    const res = await fetch("/api/auth/status");
    const data = await res.json();
    
    if (data.loggedIn && data.user) {
      const user = data.user;
      const displayName = `${user.name} ${user.nickname ? "(" + user.nickname + ")" : ""}`;

      // NOVÉ: Všetky odkazy presunuté do používateľského menu
      const menuHtml = `
        <div class="user-menu-container" id="userMenuContainer" style="margin-left: 15px; position: relative; display: inline-block;">
          <button class="user-menu-btn" id="userMenuBtn" style="background: none; border: none; color: white; font-weight: bold; cursor: pointer; font-size: 14px;">👤 ${displayName} ▼</button>
          <div class="user-menu-content" style="display: none; position: absolute; right: 0; background-color: #f9f9f9; min-width: 180px; box-shadow: 0px 8px 16px 0px rgba(0,0,0,0.2); z-index: 1000; border-radius: 4px; overflow: hidden;">
            <a href="/dashboard.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏠 Dashboard</a>
            <a href="/companies.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏢 Správa (Moje firmy)</a>
            <a href="/clients.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">👥 Zákazníci</a>
            <a href="/settings.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">⚙️ Nastavenia</a>
            <a href="/index.html" onclick="localStorage.clear()" style="color: #dc3545; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px; border-top: 1px solid #eee;">🚪 Odhlásiť sa</a>
          </div>
        </div>
      `;

      const tempDiv = document.createElement("div");
      tempDiv.innerHTML = menuHtml;
      const menuElement = tempDiv.firstElementChild;

      menuElement.onmouseenter = () => menuElement.querySelector(".user-menu-content").style.display = "block";
      menuElement.onmouseleave = () => menuElement.querySelector(".user-menu-content").style.display = "none";

      navLinks.appendChild(menuElement);
    }
  } catch (e) {
    console.error("Nepodarilo sa načítať stav prihlásenia pre menu", e);
  }
}