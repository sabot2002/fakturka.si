// navbar.js

document.addEventListener("DOMContentLoaded", () => {
  // Inicializácia menu pri načítaní akejkoľvek stránky
  renderGlobalDrafts();
});

async function renderGlobalDrafts() {
  // OPRAVA: Nájdeme menu podľa triedy (iné stránky) alebo podľa ID (dashboard)
  const navLinks =
    document.querySelector(".top-nav-links") ||
    document.getElementById("topNavLinks");
  if (!navLinks) return;

  // Odstránime staré menu, ak existuje
  const oldMenu = document.getElementById("globalDraftsMenu");
  if (oldMenu) oldMenu.remove();

  // Nájdeme všetky rozpracované dokumenty v pamäti
  const draftKeys = Object.keys(localStorage).filter(
    (k) => k.startsWith("draft_cp_") && k !== "draft_cp_null",
  );

  if (draftKeys.length === 0) return;

  // Potrebujeme mená firiem a zákazníkov, tak si ich stiahneme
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

  // Zoradíme ich od najnovších (najvyššie číslo)
  draftKeys.sort((a, b) => {
    const numA = parseInt(a.replace("draft_cp_", ""));
    const numB = parseInt(b.replace("draft_cp_", ""));
    return numB - numA;
  });

  draftKeys.forEach((key) => {
    const draftNum = key.replace("draft_cp_", "");
    const draftData = JSON.parse(localStorage.getItem(key));

    // Zistíme mená
    const comp = companies.find(
      (c) => String(c.id) === String(draftData.companyId),
    );
    const cli = clients.find(
      (c) => String(c.id) === String(draftData.clientId),
    );

    const compName = comp ? comp.name : "Nevybraná firma";
    const cliName = cli ? cli.name : "Nevybraný zákazník";

    draftLinksHtml += `
      <a href="/quotation.html?draft=${draftNum}" style="display: block; padding: 10px 15px; color: #333; text-decoration: none; border-bottom: 1px solid #eee; font-size: 13px; white-space: nowrap;">
        <strong style="color: #0056b3;">CP${draftNum}</strong> - ${compName} - ${cliName}
      </a>
    `;
  });

  // Vytvoríme HTML pre menu
  const menuHtml = `
    <div class="nav-dropdown" id="globalDraftsMenu" style="position: relative; display: inline-block;">
      <a href="#" class="nav-dropdown-btn" style="color: #ff6b6b; font-weight: bold; text-decoration: none;">⚠️ Rozpracované (${draftKeys.length}) ▼</a>
      <div class="nav-dropdown-content" style="display: none; position: absolute; background: white; min-width: 300px; box-shadow: 0 8px 16px rgba(0,0,0,0.2); z-index: 1000; right: 0; border-radius: 4px; margin-top: 5px; max-height: 400px; overflow-y: auto;">
        ${draftLinksHtml}
      </div>
    </div>
  `;

  // Vložíme ho do navbaru (pred odkaz "Nastavenia")
  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = menuHtml;
  const menuElement = tempDiv.firstElementChild;

  // OPRAVA: Vložíme ho na správne miesto podľa toho, aký kontajner sme našli
  if (navLinks.id === "topNavLinks") {
    navLinks.insertBefore(menuElement, navLinks.firstChild);
  } else {
    navLinks.insertBefore(menuElement, navLinks.firstChild);
  }

  // Pridáme hover efekt
  menuElement.onmouseenter = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display =
      "block");
  menuElement.onmouseleave = () =>
    (menuElement.querySelector(".nav-dropdown-content").style.display = "none");
}
