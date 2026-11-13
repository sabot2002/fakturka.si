document.addEventListener("DOMContentLoaded", async () => {
  // 1. Aplikovanie farieb z nastavení
  try {
    const res = await fetch("/api/settings");
    if (res.ok) {
      const settings = await res.json();
      if (settings.primaryColor) {
        // Dynamicky prepíšeme hlavnú farbu v celom dokumente
        const style = document.createElement("style");
        style.innerHTML = `
                    .btn-primary, .top-nav { background-color: ${settings.primaryColor} !important; }
                    .top-nav-brand { color: white !important; }
                `;
        document.head.appendChild(style);
      }
    }
  } catch (e) {
    console.error("Nepodarilo sa načítať farby", e);
  }

  // 2. Prípadné odkazy na rozpracované ponuky
  const manageMenu = document.querySelector(".nav-dropdown-content");
  if (manageMenu) {
    const draftKeys = Object.keys(localStorage).filter((key) =>
      key.startsWith("draft_cp_"),
    );
    draftKeys.sort(
      (a, b) =>
        parseInt(a.replace("draft_cp_", "")) -
        parseInt(b.replace("draft_cp_", "")),
    );

    draftKeys.forEach((key) => {
      try {
        const draft = JSON.parse(localStorage.getItem(key));
        const hasRealItems =
          draft.items &&
          draft.items.some((item) => item.desc && item.desc.trim() !== "");
        if (hasRealItems) {
          const cpNumber = key.replace("draft_cp_", "");
          const draftLink = document.createElement("a");
          draftLink.href = `/quotation.html?draft=${cpNumber}`;
          draftLink.className = "nav-alert-link";
          draftLink.style.color = "#dc3545";
          draftLink.style.fontWeight = "bold";
          draftLink.innerHTML = `⚠️ Rozpracovaná CP${cpNumber}`;
          manageMenu.prepend(draftLink);
        }
      } catch (e) {}
    });
  }
});
