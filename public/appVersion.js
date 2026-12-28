(async () => {
  const brand = document.querySelector(".top-nav-brand");
  if (!brand) return;

  let brandGroup = document.querySelector(".top-nav-brand-group");
  if (!brandGroup) {
    brandGroup = document.createElement("div");
    brandGroup.className = "top-nav-brand-group";
    brand.parentElement.insertBefore(brandGroup, brand);
    brandGroup.appendChild(brand);
  }

  let versionElement = document.getElementById("appVersion");
  if (!versionElement) {
    versionElement = document.createElement("span");
    versionElement.id = "appVersion";
    versionElement.className = "top-nav-version";
    versionElement.setAttribute("aria-label", "Verzia aplikácie");
    brandGroup.appendChild(versionElement);
  }

  try {
    const response = await fetch("/app-version.txt", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const version = (await response.text()).trim();
    if (!/^\d+\.\d{2,}$/.test(version)) {
      throw new Error("Server vrátil neplatné číslo verzie.");
    }
    versionElement.textContent = version;
  } catch (error) {
    console.error("Nepodarilo sa načítať verziu aplikácie:", error);
  }
})();
