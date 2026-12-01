// navbar.js

document.addEventListener("DOMContentLoaded", () => {
  renderGlobalDrafts();
  renderUserMenu();

  fetch("/api/settings").then(res => res.json()).then(settings => {
    const topNav = document.getElementById("mainTopNav");
    if (topNav && settings.topBarColor) {
        topNav.style.backgroundColor = settings.topBarColor;
    }
  });
});

async function renderGlobalDrafts() {
  const navLinks = document.querySelector(".top-nav-links") || document.getElementById("topNavLinks");
  if (!navLinks) return;

  const oldMenu = document.getElementById("globalDraftsMenu");
  if (oldMenu) oldMenu.remove();

  const draftKeys = Object.keys(localStorage).filter(
    (k) => (k.startsWith("draft_cp_") || k.startsWith("draft_zp_") || k.startsWith("draft_pp_")) && !k.includes("null") && !k.includes("undefined") && !k.includes("NaN")
  );
  if (draftKeys.length === 0) return;

  let itemsHtml = "";
  draftKeys.sort().reverse().forEach((key) => {
    try {
      const draft = JSON.parse(localStorage.getItem(key));
      const type = key.startsWith("draft_zp_") ? "ZP" : key.startsWith("draft_pp_") ? "PP" : "CP";
      const num = key.split("_").pop();
      const typeLabel = type === "CP" ? "CP" : type === "ZP" ? "ZP" : "FA";
      const itemCount = (draft.items || []).filter(i => i.desc && i.desc.trim()).length;
      const dateStr = draft.issueDate || "";
      itemsHtml += `<a href="/quotation.html?draft=${num}&type=${type}">
        <strong>${typeLabel} #${num}</strong>
        <span style="font-size:11px; color:#888; display:block;">${itemCount} položiek${dateStr ? " · " + dateStr : ""}</span>
      </a>`;
    } catch (e) { /* poškodený draft preskočíme */ }
  });

  if (!itemsHtml) return;

  const container = document.createElement("div");
  container.id = "globalDraftsMenu";
  container.className = "nav-dropdown";
  container.innerHTML = `
    <span class="nav-dropdown-btn">📝 Rozpracované (${draftKeys.length}) ▼</span>
    <div class="nav-dropdown-content">${itemsHtml}</div>
  `;
  const userMenu = document.getElementById("userMenuContainer");
  if (userMenu) {
      navLinks.insertBefore(container, userMenu);
  } else {
      navLinks.appendChild(container);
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
      
      const isAdmin = user.isAdmin || sessionStorage.getItem("adminPwd");
      const btnBg = isAdmin ? "#ffc107" : "#ffffff";
      const btnColor = isAdmin ? "#000000" : "#333333";
      const icon = isAdmin ? "🔓" : "🔐";

      const menuHtml = `
        <div style="display: flex; align-items: center; gap: 15px; white-space: nowrap;">
            <button id="globalAdminBtn" style="padding: 8px 12px; font-size: 13px; border: none; border-radius: 4px; cursor: pointer; font-weight: bold; background-color: ${btnBg}; color: ${btnColor}; box-shadow: 0 1px 3px rgba(0,0,0,0.2);" onclick="toggleGlobalAdmin()">
                ${icon} Lock / Unlock
            </button>
            <div class="user-menu-container" id="userMenuContainer" style="position: relative; display: inline-block;">
              <button class="user-menu-btn" id="userMenuBtn" style="background: none; border: none; color: white; font-weight: bold; cursor: pointer; font-size: 14px;">👤 ${displayName} ▼</button>
              <div class="user-menu-content" style="display: none; position: absolute; right: 0; background-color: #f9f9f9; min-width: 200px; box-shadow: 0px 8px 16px 0px rgba(0,0,0,0.2); z-index: 1000; border-radius: 4px; overflow: hidden; top: 100%;">
                <a href="/dashboard.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏠 Dashboard</a>
                <a href="/companies.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">🏢 Moje firmy</a>
                <a href="/clients.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">👥 Klienti / Dodávatelia</a>
                <a href="/sklad.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">📦 Sklad / Cenník</a>
                <a href="/settings.html" style="color: black; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px;">⚙️ Nastavenia</a>
                <a href="/index.html" onclick="localStorage.clear(); sessionStorage.clear();" style="color: #dc3545; padding: 12px 16px; text-decoration: none; display: block; font-size: 14px; border-top: 1px solid #eee;">🚪 Odhlásiť sa</a>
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
    }
  } catch (e) {
    console.error("Nepodarilo sa načítať stav prihlásenia pre menu", e);
  }
}

async function toggleGlobalAdmin() {
    const btn = document.getElementById("globalAdminBtn");
    const isAdmin = sessionStorage.getItem("adminPwd");
    
    if (isAdmin) {
        sessionStorage.removeItem("adminPwd");
        btn.innerHTML = "🔐 Lock / Unlock";
        btn.style.backgroundColor = "#ffffff";
        btn.style.color = "#333333";
        if (typeof renderTable === "function") renderTable(); 
    } else {
        const newPwd = prompt("Zadajte ADMINISTRÁTORSKÉ heslo:");
        if (!newPwd) return;
        try {
            const res = await fetch("/api/auth/verify-admin", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: newPwd })
            });
            const data = await res.json();
            if (data.success) {
                sessionStorage.setItem("adminPwd", newPwd);
                btn.innerHTML = "🔓 Lock / Unlock";
                btn.style.backgroundColor = "#ffc107";
                btn.style.color = "#000000";
                if (typeof renderTable === "function") renderTable();
            } else {
                alert("Nesprávne heslo.");
            }
        } catch(e) { alert("Chyba pri overení hesla."); }
    }
}