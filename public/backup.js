(() => {
  const byId = (id) => document.getElementById(id);
  const createStatus = byId("createStatus");
  const restoreStatus = byId("restoreStatus");
  const verifyStatus = byId("verifyStatus");
  const fakturujCheckStatus = byId("fakturujCheckStatus");
  const companySelects = [
    byId("backupCompany"),
    byId("restoreCompany"),
    byId("fakturujCheckCompany"),
  ];
  let backupFormatLoaded = false;
  let backupFormat = "zip";

  function setStatus(element, message, type = "") {
    element.textContent = message;
    element.className = `status${type ? ` ${type}` : ""}`;
  }

  function formatBackupCreatedAt(createdAt) {
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("sk-SK", {
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(date);
  }

  async function loadCompanies() {
    const response = await fetch("/api/backups/companies");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Firmy sa nepodarilo načítať.");
    for (const [index, select] of companySelects.entries()) {
      select.replaceChildren(new Option(
        index === 1 ? "-- Použiť firmu zo zálohy --" : "-- Vyberte firmu --",
        "",
      ));
      for (const company of data) {
        select.add(new Option(company.name, company.id));
      }
    }
  }

  function updateScopeControls() {
    byId("backupCompanyGroup").hidden = byId("backupScope").value !== "COMPANY";
    byId("restoreCompanyGroup").hidden = byId("restoreScope").value !== "COMPANY";
  }

  function displayFakturujCheckResults(results) {
    const container = byId("fakturujCheckResults");
    container.replaceChildren();
    if (!results.length) return;

    const table = document.createElement("table");
    const headers = ["Lokálne číslo", "Typ", "Číslo Fakturuj.si", "Vzdialené ID", "Výsledok"];
    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    for (const label of headers) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      headerRow.append(cell);
    }
    head.append(headerRow);
    table.append(head);

    const statusLabels = {
      exists: "Existuje",
      missing: "Chýba (404)",
      error: "Nepodarilo sa overiť",
      unsupported: "Nepodporovaný typ",
      not_linked: "Bez vzdialeného ID",
    };
    const body = document.createElement("tbody");
    for (const result of results) {
      const row = document.createElement("tr");
      for (const value of [
        result.number,
        result.type,
        result.remoteNumber,
        result.remoteId,
        [statusLabels[result.status] || result.status, result.detail].filter(Boolean).join(": "),
      ]) {
        const cell = document.createElement("td");
        cell.textContent = String(value || "—");
        row.append(cell);
      }
      body.append(row);
    }
    table.append(body);
    container.append(table);
  }

  async function checkFakturujDocuments() {
    const companyId = byId("fakturujCheckCompany").value;
    if (!companyId) {
      setStatus(fakturujCheckStatus, "Vyberte firmu.", "error");
      return;
    }
    const button = byId("checkFakturujDocumentsBtn");
    button.disabled = true;
    byId("fakturujCheckResults").replaceChildren();
    setStatus(fakturujCheckStatus, "Kontrolujem vzdialené ID dokladov. Môže to chvíľu trvať.");
    try {
      const response = await fetch("/api/backups/fakturuj/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Kontrola dokladov zlyhala.");
      displayFakturujCheckResults(result.results);

      const counts = result.counts;
      const checkedCount = counts.exists + counts.missing + counts.error;
      const summary = `Firma ${result.companyName}: nájdené ${counts.exists}, chýbajúce ${counts.missing}, neoverené ${counts.error + counts.unsupported}.`;
      const status = counts.error > 0
        ? "error"
        : counts.missing > 0 || counts.unsupported > 0
          ? "warning"
          : "success";
      setStatus(
        fakturujCheckStatus,
        checkedCount === 0 && counts.unsupported === 0
          ? `${summary} Nenašli sa doklady s uloženým vzdialeným ID.`
          : summary,
        status,
      );
    } catch (error) {
      setStatus(fakturujCheckStatus, error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  function displayBackupArtifacts(artifacts, headingText) {
    const container = byId("backupArtifacts");
    container.replaceChildren();
    if (!artifacts?.length) return;
    const heading = document.createElement("strong");
    heading.textContent = headingText;
    container.append(heading);
    for (const artifact of artifacts) {
      const link = document.createElement("a");
      link.href = artifact.downloadUrl;
      link.download = artifact.fileName;
      link.textContent = artifact.component === "database"
        ? `Databázová záloha: ${artifact.fileName}`
        : artifact.component === "data"
          ? `Dátová časť ${artifact.index}: ${artifact.fileName}`
          : `Záloha: ${artifact.fileName}`;
      container.append(link);
    }
  }

  async function loadBackupConfig() {
    const response = await fetch("/api/backups/config");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Nastavenie formátu záloh sa nepodarilo načítať.");
    if (!["zip", "fktbackup"].includes(data.format)) {
      throw new Error("Server vrátil neznámy formát zálohy.");
    }
    backupFormat = data.format;
    backupFormatLoaded = true;
    byId("backupFormatHelp").textContent = backupFormat === "zip"
      ? "Aktívny formát: ZIP. Databáza a DATA sa ukladajú do bežných nešifrovaných ZIP súborov; DATA sa rozdelí na časti do 1 GB. Obsah môže prečítať každý, kto získa súbory."
      : "Aktívny formát: FKTBACKUP. Vytvorí sa jeden šifrovaný súbor, jeho limit je 2 GB. Na obnovu je potrebný pôvodný BACKUP_ENCRYPTION_KEY.";
  }

  async function createBackup() {
    const scope = byId("backupScope").value;
    const companyId = byId("backupCompany").value;
    if (scope === "COMPANY" && !companyId) {
      setStatus(createStatus, "Najprv vyberte firmu.", "error");
      return;
    }
    const button = byId("createBackupBtn");
    button.disabled = true;
    const destination = byId("backupDestination").value;
    setStatus(createStatus, destination === "computer"
      ? "Pripravujem zálohu. Pri väčšom archíve to môže chvíľu trvať."
      : "Pripravujem a nahrávam zálohu do cloudu. Pri väčšom archíve to môže chvíľu trvať.");
    try {
      const endpoint = backupFormat === "fktbackup"
        ? destination === "computer"
          ? "/api/backups/create"
          : `/api/backups/cloud/${destination}/upload`
        : destination === "computer"
          ? "/api/backups/create-set"
          : `/api/backups/cloud/${destination}/upload-set`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope,
          companyId: scope === "COMPANY" ? companyId : null,
          includeCredentials: byId("includeCredentials").checked,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Zálohu sa nepodarilo vytvoriť.");
      const createdAt = formatBackupCreatedAt(result.createdAt);
      const creationTime = createdAt
        ? ` Čas vytvorenia: ${createdAt} (lokálny čas; v názve súboru je UTC).`
        : "";
      if (destination !== "computer") {
        setStatus(createStatus, `${result.message || "Záloha bola nahratá do cloudu."}${creationTime}`, "success");
        displayBackupArtifacts([]);
        await loadCloudFiles();
        return;
      }
      if (backupFormat === "fktbackup") {
        displayBackupArtifacts([{
          component: "archive",
          fileName: result.fileName,
          downloadUrl: result.downloadUrl,
        }], "Šifrovaný záložný súbor:");
        setStatus(createStatus, `Záloha je pripravená na stiahnutie.${creationTime}`, "success");
        return;
      }
      displayBackupArtifacts(result.artifacts);
      const partCount = result.artifacts.filter((artifact) => artifact.component === "data").length;
      const partsLabel = partCount === 1
        ? "1 dátová časť"
        : partCount >= 2 && partCount <= 4
          ? `${partCount} dátové časti`
          : `${partCount} dátových častí`;
      setStatus(
        createStatus,
        `Zálohovacia sada je pripravená: databázová záloha a ${partsLabel}. Stiahnite všetky súbory nižšie do 2 hodín.${creationTime}`,
        "success",
      );
    } catch (error) {
      setStatus(createStatus, error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function restoreBackup() {
    const scope = byId("restoreScope").value;
    const companyId = scope === "COMPANY" ? byId("restoreCompany").value : "";
    const files = [...byId("restoreFiles").files];
    if (files.length === 0) {
      setStatus(restoreStatus, "Vyberte súbor FKTBACKUP alebo databázu a všetky dátové časti zálohy.", "error");
      return;
    }
    const requiredConfirmation = scope === "COMPANY"
      ? "OBNOVIŤ FIRMU"
      : "OBNOVIŤ CELÚ ZÁLOHU";
    if (byId("restoreConfirmation").value.trim() !== requiredConfirmation) {
      setStatus(restoreStatus, `Do poľa Potvrdenie napíšte presne: ${requiredConfirmation}`, "error");
      return;
    }
    const description = scope === "COMPANY"
      ? `obnoviť firmu ${byId("restoreCompany").selectedOptions[0]?.textContent || "uvedenú v zálohe"}`
      : "prepísať celú databázu aj dátový priečinok";
    if (!window.confirm(`Naozaj chcete ${description}?`)) return;

    const button = byId("restoreBtn");
    button.disabled = true;
    const uploadedTokens = [];
    setStatus(restoreStatus, `Nahrávam ${files.length} súborov zálohy na kontrolu.`);
    try {
      for (let index = 0; index < files.length; index += 1) {
        const formData = new FormData();
        formData.append("backup", files[index]);
        setStatus(restoreStatus, `Nahrávam súbor ${index + 1} z ${files.length}: ${files[index].name}`);
        const uploadResponse = await fetch("/api/backups/restore-part", {
          method: "POST",
          body: formData,
        });
        const uploadData = await uploadResponse.json();
        if (!uploadResponse.ok) throw new Error(uploadData.error || `Súbor ${files[index].name} sa nepodarilo nahrať.`);
        uploadedTokens.push(uploadData.token);
      }
      setStatus(restoreStatus, "Všetky súbory sú nahraté. Prebieha kontrola a obnova; aplikácia bude dočasne nedostupná.");
      const response = await fetch("/api/backups/restore-set", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uploadTokens: uploadedTokens,
          confirmation: requiredConfirmation,
          scope,
          companyId: companyId || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Obnovu sa nepodarilo dokončiť.");
      setStatus(restoreStatus, `${data.message} Odporúčame aplikáciu znovu načítať.`, "success");
      byId("restoreFiles").value = "";
      byId("restoreConfirmation").value = "";
    } catch (error) {
      const cleanup = await Promise.allSettled(uploadedTokens.map((token) => fetch(
        `/api/backups/restore-part/${encodeURIComponent(token)}`,
        { method: "DELETE" },
      )));
      const failedCleanup = cleanup.some((result) => result.status === "rejected"
        || !result.value.ok);
      setStatus(restoreStatus, failedCleanup
        ? `${error.message} Niektoré dočasné súbory sa nepodarilo odstrániť; automaticky sa vymažú do 6 hodín.`
        : error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function verifyBackup() {
    const files = [...byId("restoreFiles").files];
    if (files.length === 0) {
      setStatus(verifyStatus, "Vyberte jeden súbor FKTBACKUP alebo databázu a všetky časti ZIP zálohy.", "error");
      return;
    }
    const button = byId("verifyBackupBtn");
    const uploadedTokens = [];
    button.disabled = true;
    try {
      for (let index = 0; index < files.length; index += 1) {
        const formData = new FormData();
        formData.append("backup", files[index]);
        setStatus(verifyStatus, `Nahrávam súbor ${index + 1} z ${files.length}: ${files[index].name}`);
        const uploadResponse = await fetch("/api/backups/restore-part", {
          method: "POST",
          body: formData,
        });
        const uploadData = await uploadResponse.json();
        if (!uploadResponse.ok) {
          throw new Error(uploadData.error || `Súbor ${files[index].name} sa nepodarilo nahrať.`);
        }
        uploadedTokens.push(uploadData.token);
      }

      setStatus(verifyStatus, "Kontrolujem archívy, úplnosť sady a všetky kontrolné súčty. Pri veľkej zálohe to môže chvíľu trvať.");
      const response = await fetch("/api/backups/verify-set", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadTokens: uploadedTokens }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Overenie zálohy zlyhalo.");

      const size = new Intl.NumberFormat("sk-SK", {
        maximumFractionDigits: 1,
      }).format(result.dataSize / (1024 * 1024));
      const createdAt = formatBackupCreatedAt(result.createdAt);
      const details = [
        result.scope === "COMPANY" ? `Firma: ${result.companyName || result.companyId}` : "Rozsah: celý systém",
        createdAt ? `Vytvorená: ${createdAt}` : "",
        `Databáza: ${result.databaseTableCount} tabuliek, ${result.databaseRowCount} záznamov`,
        `Súbory DATA: ${result.dataFileCount} (${size} MB)`,
      ].filter(Boolean).join("\n");
      setStatus(verifyStatus, `${result.message}\n${details}`, "success");
    } catch (error) {
      const cleanup = await Promise.allSettled(uploadedTokens.map((token) => fetch(
        `/api/backups/restore-part/${encodeURIComponent(token)}`,
        { method: "DELETE" },
      )));
      const failedCleanup = cleanup.some((result) => result.status === "rejected"
        || !result.value.ok);
      setStatus(verifyStatus, failedCleanup
        ? `${error.message} Niektoré dočasné súbory sa nepodarilo odstrániť; automaticky sa vymažú do 6 hodín.`
        : error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function loadCloudStatus() {
    try {
      const response = await fetch("/api/backups/cloud");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Stav cloudových úložísk sa nepodarilo načítať.");
      byId("oauthRedirectUri").textContent = data.redirectUri || "Nedostupná";
      for (const provider of ["google", "onedrive"]) {
        const config = data.providers?.[provider] || {};
        byId(`${provider}ClientId`).value = config.clientId || "";
        if (provider === "onedrive") {
          byId("onedriveTenant").value = config.tenant || "common";
        }
        setStatus(
          byId(`${provider}Status`),
          config.connected ? "Pripojené." : config.configured ? "Nastavené, ale nepripojené." : "Nenakonfigurované.",
          config.connected ? "success" : "",
        );
      }
      await loadCloudFiles();
    } catch (error) {
      for (const provider of ["google", "onedrive"]) {
        setStatus(byId(`${provider}Status`), error.message, "error");
      }
    }
  }

  async function loadCloudFiles() {
    const provider = byId("cloudRestoreProvider").value;
    const select = byId("cloudBackupFile");
    select.replaceChildren(new Option("Načítavam zálohy...", ""));
    try {
      const response = await fetch(`/api/backups/cloud/${provider}/files`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Zoznam záloh sa nepodarilo načítať.");
      select.replaceChildren(new Option(
        data.files.length ? "-- Vyberte zálohu --" : "V cloude nie je záloha",
        "",
      ));
      for (const file of data.files) {
        const size = file.size ? ` (${(file.size / (1024 * 1024)).toFixed(1)} MB)` : "";
        const details = file.type === "set"
          ? ` — ${file.dataPartCount || 0} dátových častí${file.complete ? "" : " (neúplná sada)"}`
          : " — starý formát";
        const option = new Option(`${file.name}${details}${size}`, file.id);
        option.disabled = file.type === "set" && !file.complete;
        select.add(option);
      }
      if (data.files.length === 0) {
        setStatus(byId("cloudRestoreStatus"), "Nenašli sa žiadne zálohy Fakturka.si.");
      } else {
        setStatus(byId("cloudRestoreStatus"), "");
      }
    } catch (error) {
      select.replaceChildren(new Option("Zálohy sa nepodarilo načítať", ""));
      setStatus(byId("cloudRestoreStatus"), error.message, "error");
    }
  }

  async function restoreCloudBackup() {
    const provider = byId("cloudRestoreProvider").value;
    const selectedBackup = byId("cloudBackupFile").value;
    const scope = byId("restoreScope").value;
    const companyId = scope === "COMPANY" ? byId("restoreCompany").value : "";
    const requiredConfirmation = scope === "COMPANY"
      ? "OBNOVIŤ FIRMU"
      : "OBNOVIŤ CELÚ ZÁLOHU";
    if (!selectedBackup) {
      setStatus(byId("cloudRestoreStatus"), "Vyberte cloudovú zálohu.", "error");
      return;
    }
    if (byId("restoreConfirmation").value.trim() !== requiredConfirmation) {
      setStatus(byId("cloudRestoreStatus"), `Do poľa Potvrdenie napíšte presne: ${requiredConfirmation}`, "error");
      return;
    }
    if (!window.confirm(scope === "FULL"
      ? "Úplná obnova prepíše databázu aj dátový priečinok. Pokračovať?"
      : `Obnoviť iba firmu ${byId("restoreCompany").selectedOptions[0]?.textContent || "uvedenú v zálohe"}?`)) {
      return;
    }
    const button = byId("restoreCloudBtn");
    button.disabled = true;
    setStatus(byId("cloudRestoreStatus"), "Prebieha sťahovanie a obnova cloudovej zálohy.");
    try {
      const legacy = selectedBackup.startsWith("legacy:");
      const response = await fetch(`/api/backups/cloud/${provider}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(legacy
            ? { fileId: selectedBackup.slice("legacy:".length) }
            : { backupId: selectedBackup }),
          scope,
          companyId: companyId || null,
          confirmation: requiredConfirmation,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Cloudovú zálohu sa nepodarilo obnoviť.");
      setStatus(byId("cloudRestoreStatus"), `${data.message} Odporúčame aplikáciu znovu načítať.`, "success");
      byId("restoreConfirmation").value = "";
    } catch (error) {
      setStatus(byId("cloudRestoreStatus"), error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function saveProvider(provider) {
    const button = document.querySelector(`[data-save-provider="${provider}"]`);
    button.disabled = true;
    try {
      const response = await fetch(`/api/backups/cloud/${provider}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: byId(`${provider}ClientId`).value.trim(),
          clientSecret: byId(`${provider}ClientSecret`).value,
          ...(provider === "onedrive" ? { tenant: byId("onedriveTenant").value.trim() || "common" } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Nastavenie sa nepodarilo uložiť.");
      byId(`${provider}ClientSecret`).value = "";
      setStatus(byId(`${provider}Status`), data.message || "Nastavenie bolo uložené.", "success");
      await loadCloudStatus();
    } catch (error) {
      setStatus(byId(`${provider}Status`), error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function connectProvider(provider) {
    try {
      const response = await fetch(`/api/backups/cloud/${provider}/authorize`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Cloudové úložisko sa nepodarilo pripojiť.");
      window.location.assign(data.authorizationUrl);
    } catch (error) {
      setStatus(byId(`${provider}Status`), error.message, "error");
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    const response = await fetch("/api/auth/status");
    const auth = await response.json();
    const hasBackupAccess = auth.loggedIn
      && (auth.user?.isAdmin === true || Number(auth.adminUnlockedUntil) > Date.now());
    byId("blockedMessage").style.display = hasBackupAccess ? "none" : "block";
    byId("backupContent").style.display = hasBackupAccess ? "block" : "none";
    if (!hasBackupAccess) return;

    try {
      await loadBackupConfig();
      await loadCompanies();
      await loadCloudStatus();
    } catch (error) {
      setStatus(createStatus, error.message, "error");
      if (!backupFormatLoaded) byId("createBackupBtn").disabled = true;
    }
    updateScopeControls();
    byId("backupScope").addEventListener("change", updateScopeControls);
    byId("restoreScope").addEventListener("change", updateScopeControls);
    byId("createBackupBtn").addEventListener("click", () => void createBackup());
    byId("restoreBtn").addEventListener("click", () => void restoreBackup());
    byId("verifyBackupBtn").addEventListener("click", () => void verifyBackup());
    byId("checkFakturujDocumentsBtn").addEventListener("click", () => void checkFakturujDocuments());
    document.querySelectorAll("[data-save-provider]").forEach((button) => {
      button.addEventListener("click", () => void saveProvider(button.dataset.saveProvider));
    });
    document.querySelectorAll("[data-connect-provider]").forEach((button) => {
      button.addEventListener("click", () => void connectProvider(button.dataset.connectProvider));
    });
    byId("cloudRestoreProvider").addEventListener("change", () => void loadCloudFiles());
    byId("refreshCloudFilesBtn").addEventListener("click", () => void loadCloudFiles());
    byId("restoreCloudBtn").addEventListener("click", () => void restoreCloudBackup());

    const query = new URLSearchParams(window.location.search);
    const cloudResult = query.get("cloud");
    if (cloudResult) {
      const provider = query.get("provider") || "";
      const status = ["google", "onedrive"].includes(provider)
        ? byId(`${provider}Status`)
        : createStatus;
      setStatus(status, cloudResult === "connected"
        ? `${provider === "google" ? "Google Drive" : "OneDrive"} bolo pripojené.`
        : `Pripojenie cloudového úložiska zlyhalo: ${query.get("message") || "neznáma chyba"}`,
      cloudResult === "connected" ? "success" : "error");
      window.history.replaceState({}, "", window.location.pathname);
    }
  });
})();
