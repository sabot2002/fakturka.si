// navbar.js

document.addEventListener("DOMContentLoaded", () => {
  renderGlobalDrafts();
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
    <div class="nav-dropdown" id="globalDraftsMenu" style="position: relative; display: inline-block;">
      <a href="#" class="nav-dropdown-btn" style="color: #ff6b6b; font-weight: bold; text-decoration: none;">⚠️ Rozpracované (${draftKeys.length}) ▼</a>
      <div class="nav-dropdown-content" style="display: none; position: absolute; background: white; min-width: 300px; box-shadow: 0 8px 16px rgba(0,0,0,0.2); z-index: 1000; right: 0; border-radius: 4px; margin-top: 5px; max-height: 400px; overflow-y: auto;">
        ${draftLinksHtml}
      </div>
    </div>
  `;

  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = menuHtml;
  const menuElement = tempDiv.firstElementChild;
  navLinks.insertBefore(menuElement, navLinks.firstChild);

  menuElement.onmouseenter = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display =
      "block");
  menuElement.onmouseleave = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display = "none");
}

function deleteDraftFromMenu(key) {
  if (confirm("Naozaj chcete natrvalo zahodiť tento rozpracovaný dokument?")) {
    localStorage.removeItem(key);
    renderGlobalDrafts();
  }
}
