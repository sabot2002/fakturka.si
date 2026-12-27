(async () => {
  const versionElement = document.getElementById("appVersion");
  if (!versionElement) return;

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
