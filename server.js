require("dotenv").config();
const express = require("express");
const session = require("express-session");
const path = require("path");
const fs = require("fs");
const xlsx = require("xlsx");
const { XMLBuilder, XMLParser } = require("fast-xml-parser");
const axios = require("axios");

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "tajny_kluc",
    resave: false,
    saveUninitialized: false, 
    cookie: { secure: false },
  })
);

app.use(express.static(path.join(__dirname, "public")));

const dataDir = path.join(__dirname, "data");
const settingsPath = path.join(dataDir, "settings.json");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);

const defaultSettings = {
  defaultCompanyId: "", activeCompanyId: "", topBarColor: "#2c3e50", adminTimeout: 60, 
  testMode: true,
  noPeppolSend: false,
  docColorCP: "#28a745", docColorZP: "#0056b3", docColorPP: "#dc3545", perCompany: {}, users: {}
};
if (!fs.existsSync(settingsPath)) fs.writeFileSync(settingsPath, JSON.stringify(defaultSettings, null, 2));

// --- POMOCNÁ FUNKCIA PRE API ---
const getApiConfig = (companyId) => {
    const specificUrl = process.env[`API_URL_COMPANY_${companyId}`];
    const specificKey = process.env[`API_KEY_COMPANY_${companyId}`];
    const specificFakturujId = process.env[`FAKTURUJ_COMPANY_ID_${companyId}`];
    
    const globalUrl = process.env.FAKTURUJ_API_URL;
    const globalKey = process.env.FAKTURUJ_API_KEY;
    
    const isDisabled = (val) => val === "none" || val === "disabled" || !val;

    if (isDisabled(specificUrl) || isDisabled(specificKey) || isDisabled(specificFakturujId)) return null;
    return { url: specificUrl, key: specificKey, fakturujCompanyId: specificFakturujId };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- AUTENTIFIKÁCIA ---
app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body;
  if (!username) return res.status(401).json({ success: false, message: "Zadajte používateľské meno." });

  const adminUser = process.env.ADMIN_USERNAME || "admin"; 
  if (username.toLowerCase() === adminUser.toLowerCase() && password === process.env.ADMIN_PASSWORD) {
    req.session.loggedIn = true;
    req.session.user = { name: "Administrátor", isAdmin: true };
    return res.json({ success: true, user: req.session.user });
  }

  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  const userSettings = settings.users || {};
  const userKeys = Object.keys(process.env).filter(k => k.startsWith("USER_") && k.endsWith("_PASSWORD"));
  
  for (const key of userKeys) {
    if (process.env[key] === password) {
      const userKey = key.replace("_PASSWORD", "");
      const userInfo = userSettings[userKey] || {};
      const validUsernames = [
        userInfo.nickname ? userInfo.nickname.toLowerCase() : "",
        userInfo.name ? userInfo.name.toLowerCase() : "",
        userKey.toLowerCase()
      ].filter(Boolean);

      if (validUsernames.includes(username.toLowerCase())) {
        req.session.loggedIn = true;
        req.session.user = { name: userInfo.name || userKey, nickname: userInfo.nickname || "", isAdmin: false, key: userKey };
        return res.json({ success: true, user: req.session.user });
      } else {
        return res.status(401).json({ success: false, message: "Heslo je správne, ale používateľské meno nesedí." });
      }
    }
  }
  res.status(401).json({ success: false, message: "Nesprávne prihlasovacie údaje." });
});

app.get("/api/auth/status", (req, res) => {
  if (req.session.loggedIn && req.session.user && req.session.user.key) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      const userSettings = settings.users || {};
      const uKey = req.session.user.key;
      if (userSettings[uKey]) {
        req.session.user.contactPerson = userSettings[uKey].contactPerson || "";
        req.session.user.phone = userSettings[uKey].phone || "";
        req.session.user.email = userSettings[uKey].email || "";
        if (userSettings[uKey].name) req.session.user.name = userSettings[uKey].name;
      }
    } catch (e) {}
  }
  res.json({ loggedIn: !!req.session.loggedIn, user: req.session.user || null });
});

app.post("/api/auth/verify-admin", (req, res) => {
  const { password } = req.body;
  if (password === process.env.ADMIN_PASSWORD) res.json({ success: true });
  else res.status(401).json({ success: false, message: "Nesprávne admin heslo." });
});

app.use("/api", (req, res, next) => {
  if (req.session.loggedIn || req.path === "/auth/login" || req.path === "/auth/status" || req.path === "/auth/verify-admin") next();
  else res.status(401).json({ error: "Neautorizovaný prístup" });
});

// --- SYSTÉMOVÉ API ---
app.get("/api/system/admin-username", (req, res) => res.json({ adminUsername: process.env.ADMIN_USERNAME || "admin" }));
app.get("/api/system/users", (req, res) => {
  const keys = Object.keys(process.env).filter(k => k.startsWith("USER_") && k.endsWith("_PASSWORD"));
  res.json(keys.map(k => k.replace("_PASSWORD", "")));
});

app.get("/api/settings", (req, res) => res.json(JSON.parse(fs.readFileSync(settingsPath, "utf8"))));
app.post("/api/settings", (req, res) => {
  try {
    const newSettings = req.body;
    const existingSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    
    const isAdminSession = req.session.user && req.session.user.isAdmin;
    const isAdminPassword = newSettings.adminPassword && newSettings.adminPassword === process.env.ADMIN_PASSWORD;

    if (!isAdminSession && !isAdminPassword) {
        newSettings.noPeppolSend = existingSettings.noPeppolSend || false;
    }
    
    delete newSettings.adminPassword;

    const adminUser = (process.env.ADMIN_USERNAME || "admin").toLowerCase();
    if (newSettings.users) {
      for (const key in newSettings.users) {
        const nick = (newSettings.users[key].nickname || "").toLowerCase();
        const name = (newSettings.users[key].name || "").toLowerCase();
        if (nick === adminUser || name === adminUser) {
          return res.status(400).json({ error: `Meno alebo prezývka "${adminUser}" je vyhradená pre administrátora.` });
        }
      }
    }
    fs.writeFileSync(settingsPath, JSON.stringify(newSettings, null, 2));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- SKLAD (XLSX) ---
app.get("/api/items", (req, res) => {
  try {
    const fileName = req.query.fileName || "sablona-sklad.xlsx";
    const filePath = path.join(__dirname, fileName);
    if (!fs.existsSync(filePath)) throw new Error(`Súbor s položkami "${fileName}" sa nenašiel.`);
    const workbook = xlsx.readFile(filePath);
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];
    res.json(xlsx.utils.sheet_to_json(worksheet));
  } catch (error) { res.status(404).json({ error: error.message }); }
});

// --- KLIENTI A FIRMY ---
const clientsPath = path.join(dataDir, "clients.json");
const companiesPath = path.join(dataDir, "companies.json");
if (!fs.existsSync(clientsPath)) fs.writeFileSync(clientsPath, "[]");
if (!fs.existsSync(companiesPath)) fs.writeFileSync(companiesPath, "[]");

app.get("/api/clients", (req, res) => res.json(JSON.parse(fs.readFileSync(clientsPath, "utf8"))));
app.post("/api/clients", (req, res) => {
  const clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
  req.body.id = Date.now().toString();
  clients.push(req.body);
  fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
  res.json({ success: true, client: req.body });
});
app.put("/api/clients/:id", (req, res) => {
  let clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
  const index = clients.findIndex(c => String(c.id) === String(req.params.id));
  if (index !== -1) {
    clients[index] = { ...clients[index], ...req.body };
    fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
    res.json({ success: true });
  } else res.status(404).json({ error: "Nenájdené" });
});
app.delete("/api/clients/:id", (req, res) => {
  try {
    let clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    clients = clients.filter(c => String(c.id) !== String(req.params.id));
    fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/companies", (req, res) => res.json(JSON.parse(fs.readFileSync(companiesPath, "utf8"))));
app.post("/api/companies", (req, res) => {
  const companies = JSON.parse(fs.readFileSync(companiesPath, "utf8"));
  req.body.id = Date.now().toString();
  companies.push(req.body);
  fs.writeFileSync(companiesPath, JSON.stringify(companies, null, 2));
  res.json({ success: true, company: req.body });
});
app.put("/api/companies/:id", (req, res) => {
  let companies = JSON.parse(fs.readFileSync(companiesPath, "utf8"));
  const index = companies.findIndex(c => String(c.id) === String(req.params.id));
  if (index !== -1) {
    companies[index] = { ...companies[index], ...req.body };
    fs.writeFileSync(companiesPath, JSON.stringify(companies, null, 2));
    res.json({ success: true });
  } else res.status(404).json({ error: "Nenájdené" });
});

app.get("/api/documents/years", (req, res) => {
  try {
    const baseDocsDir = path.join(dataDir, "documents");
    if (!fs.existsSync(baseDocsDir)) return res.json([new Date().getFullYear().toString()]);
    
    let years = new Set();
    years.add(new Date().getFullYear().toString());

    fs.readdirSync(baseDocsDir).forEach(f => {
      const fullPath = path.join(baseDocsDir, f);
      if (fs.statSync(fullPath).isDirectory() && /^\d{4}$/.test(f)) {
        years.add(f);
      } else if (f.endsWith(".xml")) {
        try {
          const doc = new XMLParser().parse(fs.readFileSync(fullPath, "utf8")).document;
          if (doc && doc.issueDate) {
            const year = doc.issueDate.split("-")[0];
            if (/^\d{4}$/.test(year)) years.add(year);
          }
        } catch(e) {}
      }
    });

    res.json(Array.from(years).sort((a, b) => b - a));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ==========================================
// --- SYNCHRONIZÁCIA S NÁHĽADOM (DIFF) ---
// ==========================================

app.post("/api/sync/clients/preview", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}` };
    const baseUrl = apiConfig.url.replace(/\/$/, "");
    
    let localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    const response = await axios.get(`${baseUrl}/clients?limit=100`, { headers });
    const remoteClients = response.data.data || [];

    let conflicts = [];
    let newFromRemote = [];
    let newFromLocal = [];

    for (const remote of remoteClients) {
      let local = localClients.find(c => 
          (c.fakturujIds && Object.values(c.fakturujIds).includes(remote._id)) || 
          (remote.ico && c.ico === remote.ico) ||
          (remote.dic && c.dic === remote.dic)
      );

      if (local) {
        let diffs = {};
        let rPhone = remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "";
        let rFields = {
          name: remote.companyName || "", ico: remote.ico || "", dic: remote.dic || "",
          icDph: remote.icDph || "", email: remote.email || "", phone: rPhone,
          address: remote.street || "", city: remote.city || "", zip: remote.postalCode || "",
          iban: remote.iban || "", swift: remote.swift || ""
        };
        let lFields = {
          name: local.name || "", ico: local.ico || "", dic: local.dic || "",
          icDph: local.icDph || "", email: local.email || "", phone: local.phone || "",
          address: local.address || "", city: local.city || "", zip: local.zip || "",
          iban: local.iban || "", swift: local.swift || ""
        };

        for (let key in rFields) {
          if (rFields[key] !== lFields[key]) {
            diffs[key] = { local: lFields[key], remote: rFields[key] };
          }
        }
        if (Object.keys(diffs).length > 0) {
          conflicts.push({ id: local.id, remoteId: remote._id, name: local.name, diffs });
        }
      } else {
        newFromRemote.push({
          name: remote.companyName, ico: remote.ico, email: remote.email, 
          phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "",
          remoteId: remote._id, role: remote.clientType === "SUPPLIER" ? "supplier" : "client"
        });
      }
    }

    localClients.forEach(local => {
        if (!local.roles) return;
        local.roles.forEach(role => {
            // Kontrolujeme, či lokálny klient má nejaké ID pre túto rolu
            if (!local.fakturujIds || !local.fakturujIds[role]) {
                // Skúsime ešte raz prehľadať remote klientov, či sa nenájde podľa IČO alebo DIČ
                const foundRemote = remoteClients.find(r => 
                    (r.ico && r.ico === local.ico) || (r.dic && r.dic === local.dic)
                );
                if (!foundRemote) {
                    newFromLocal.push({ id: local.id, name: local.name, role: role });
                }
            }
        });
    });

    res.json({ success: true, conflicts, newFromRemote, newFromLocal });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/sync/clients/apply", async (req, res) => {
  try {
    const { companyId, resolutions, importedClients, exportedClients } = req.body;
    const apiConfig = getApiConfig(companyId);
    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    let pushErrors = [];

    for (const item of resolutions) {
      let local = localClients.find(c => String(c.id) === String(item.id));
      if (!local) continue;

      for (let key in item.choices) {
        if (item.choices[key] === "local") local[key] = item.localValues[key];
        else local[key] = item.remoteValues[key];
      }

      const isSupplier = local.roles && local.roles.includes("supplier");
      const apiType = isSupplier ? "SUPPLIER" : "CLIENT";

      const payload = {
        companyId: apiConfig.fakturujCompanyId,
        companyName: local.name,
        clientType: apiType,
        countryObject: { countryCode: "SK", name: "Slovensko" }
      };
      
      if (local.ico) payload.ico = local.ico;
      if (local.dic) payload.dic = local.dic;
      if (local.icDph) payload.icDph = local.icDph;
      if (local.email) payload.email = local.email;
      if (local.address) payload.street = local.address;
      if (local.city) payload.city = local.city;
      if (local.zip) payload.postalCode = local.zip;
      if (local.iban) payload.iban = local.iban.replace(/\s+/g, '');
      if (local.swift) payload.swift = local.swift.trim().toUpperCase();
      if (local.defaultNote) payload.note = local.defaultNote;

      if (local.phone) {
        const clean = local.phone.replace(/\D/g, '');
        if (clean.length > 0) {
          payload.phoneNumber = { 
            prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", 
            value: clean.length > 9 ? clean.substring(clean.length - 9) : clean 
          };
        }
      }

      try {
        if (item.remoteId) await axios.patch(`${baseUrl}/clients/${item.remoteId}`, payload, { headers });
        else await axios.post(`${baseUrl}/clients`, payload, { headers });
        await sleep(800);
      } catch (err) {
        pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`);
      }
    }

    for (const nc of importedClients) {
      localClients.push({
        id: Date.now().toString() + Math.floor(Math.random() * 1000),
        roles: [nc.role], name: nc.name, ico: nc.ico, email: nc.email, phone: nc.phone,
        fakturujIds: { [nc.role]: nc.remoteId }
      });
    }

    if (exportedClients && exportedClients.length > 0) {
        for (const ec of exportedClients) {
            let local = localClients.find(c => String(c.id) === String(ec.id));
            if (!local) continue;

            const apiType = ec.role === "supplier" ? "SUPPLIER" : "CLIENT";
            const payload = {
                companyId: apiConfig.fakturujCompanyId,
                companyName: local.name,
                clientType: apiType,
                countryObject: { countryCode: "SK", name: "Slovensko" }
            };
            if (local.ico) payload.ico = local.ico;
            if (local.dic) payload.dic = local.dic;
            if (local.icDph) payload.icDph = local.icDph;
            if (local.email) payload.email = local.email;
            if (local.address) payload.street = local.address;
            if (local.city) payload.city = local.city;
            if (local.zip) payload.postalCode = local.zip;
            if (local.iban) payload.iban = local.iban.replace(/\s+/g, '');
            if (local.swift) payload.swift = local.swift.trim().toUpperCase();
            if (local.defaultNote) payload.note = local.defaultNote;

            if (local.phone) {
                const clean = local.phone.replace(/\D/g, '');
                if (clean.length > 0) {
                payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
                }
            }

            try {
                const postRes = await axios.post(`${baseUrl}/clients`, payload, { headers });
                const newId = postRes.data.id || postRes.data._id || postRes.data.data?.id || postRes.data.data?._id;
                if (newId) {
                    if (!local.fakturujIds) local.fakturujIds = {};
                    local.fakturujIds[ec.role] = newId;
                }
                await sleep(800);
            } catch (err) {
                pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`);
            }
        }
    }

    fs.writeFileSync(clientsPath, JSON.stringify(localClients, null, 2));
    res.json({ success: true, message: `Zmeny boli uložené. ${pushErrors.length > 0 ? 'Chyby: ' + pushErrors.join(', ') : ''}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// --- RÝCHLA SYNCHRONIZÁCIA ---
// ==========================================
app.post("/api/sync/clients", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API alebo je vypnuté." });

    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    if (settings.testMode) return res.json({ success: true, message: "Testovací režim: Synchronizácia kontaktov je zablokovaná." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");
    
    let localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    let stats = { pulled: 0, pushed: 0, updated: 0, errors: [] };

    // 1. PUSH FAZA (Najprv odošleme tvoje lokálne zmeny na Fakturuj.si)
    for (const local of localClients) {
      if (!local.roles || local.roles.length === 0) continue;

      for (const role of local.roles) {
        const apiType = role === "supplier" ? "SUPPLIER" : "CLIENT";
        if (!local.fakturujIds) local.fakturujIds = {};
        const remoteId = local.fakturujIds[role];

        let phoneObj = undefined;
        if (local.phone) {
            const cleanPhone = local.phone.replace(/\D/g, '');
            if (cleanPhone.length > 9) {
                phoneObj = { prefix: cleanPhone.substring(0, cleanPhone.length - 9), value: cleanPhone.substring(cleanPhone.length - 9) };
            } else if (cleanPhone.length > 0) {
                phoneObj = { prefix: "421", value: cleanPhone };
            }
        }

        const payload = {
          companyId: apiConfig.fakturujCompanyId,
          companyName: local.name,
          clientType: apiType,
          countryObject: { countryCode: "SK", name: "Slovensko" }
        };
        
        if (local.ico) payload.ico = local.ico;
        if (local.dic) payload.dic = local.dic;
        if (local.icDph) payload.icDph = local.icDph;
        if (local.email) payload.email = local.email;
        if (phoneObj) payload.phoneNumber = phoneObj;
        if (local.address) payload.street = local.address;
        if (local.city) payload.city = local.city;
        if (local.zip) payload.postalCode = local.zip;
        if (local.iban) payload.iban = local.iban.replace(/\s+/g, '');
        if (local.swift) payload.swift = local.swift.trim().toUpperCase();
        if (local.defaultNote) payload.note = local.defaultNote;

        try {
          if (remoteId) {
            await axios.patch(`${baseUrl}/clients/${remoteId}`, payload, { headers });
            stats.updated++;
            await sleep(800); 
          } else {
            const postRes = await axios.post(`${baseUrl}/clients`, payload, { headers });
            const newId = postRes.data.id || postRes.data._id || postRes.data.data?.id || postRes.data.data?._id;
            if (newId) {
              local.fakturujIds[role] = newId;
            }
            stats.pushed++;
            await sleep(800);
          }
        } catch (err) {
          stats.errors.push(`${local.name} (${role}): ${err.response?.data ? JSON.stringify(err.response.data) : err.message}`);
        }
      }
    }
    fs.writeFileSync(clientsPath, JSON.stringify(localClients, null, 2));

    // 2. PULL FAZA (Teraz stiahneme všetko z Fakturuj.si)
    try {
      const response = await axios.get(`${baseUrl}/clients?limit=100`, { headers });
      const remoteClients = response.data.data || [];

      for (const remote of remoteClients) {
        let local = localClients.find(c => 
            (c.fakturujIds && Object.values(c.fakturujIds).includes(remote._id)) || 
            (remote.ico && c.ico === remote.ico) ||
            (remote.dic && c.dic === remote.dic)
        );

        if (local) {
          local.name = remote.companyName || local.name;
          local.ico = remote.ico || local.ico;
          local.dic = remote.dic || local.dic;
          local.icDph = remote.icDph || local.icDph;
          local.email = remote.email || local.email;
          if (remote.phoneNumber) local.phone = `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}`;
          local.iban = remote.iban || local.iban;
          local.swift = remote.swift || local.swift;
          local.address = remote.street || local.address;
          local.city = remote.city || local.city;
          local.zip = remote.postalCode || local.zip;
          
          if (!local.fakturujIds) local.fakturujIds = {};
          local.fakturujIds[remote.clientType.toLowerCase()] = remote._id;
          stats.pulled++;
        } else {
          const newLocal = {
            id: Date.now().toString() + Math.floor(Math.random() * 1000),
            roles: [remote.clientType === "SUPPLIER" ? "supplier" : "client"],
            name: remote.companyName,
            ico: remote.ico || "",
            dic: remote.dic || "",
            icDph: remote.icDph || "",
            email: remote.email || "",
            phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "",
            iban: remote.iban || "",
            swift: remote.swift || "",
            address: remote.street || "",
            city: remote.city || "",
            zip: remote.postalCode || "",
            country: remote.countryObject?.name || "Slovensko",
            fakturujIds: { [remote.clientType.toLowerCase()]: remote._id }
          };
          localClients.push(newLocal);
          stats.pulled++;
        }
      }
      fs.writeFileSync(clientsPath, JSON.stringify(localClients, null, 2));
    } catch (err) {
      stats.errors.push(`Chyba pri sťahovaní (Pull): ${err.message}`);
    }

    let msg = `Sync dokončený: Odoslaných zmien ${stats.updated + stats.pushed}, Stiahnutých ${stats.pulled}.`;
    if (stats.errors.length > 0) msg += ` Chyby: ${stats.errors.slice(0, 3).join(", ")}...`;
    
    res.json({ success: stats.errors.length === 0, message: msg });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/sync/items", async (req, res) => {
    try {
      const { companyId } = req.body;
      const apiConfig = getApiConfig(companyId);
      
      if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });
  
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      if (settings.testMode) return res.json({ success: true, message: "Testovací režim: Odoslanie cenníka je zablokované." });
  
      let fileName = settings.perCompany?.[companyId]?.itemsFileName || "sablona-sklad.xlsx";
      const filePath = path.join(__dirname, fileName);
      if (!fs.existsSync(filePath)) throw new Error(`Súbor "${fileName}" sa nenašiel.`);
      
      const workbook = xlsx.readFile(filePath);
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const items = xlsx.utils.sheet_to_json(worksheet);
      
      const baseUrl = apiConfig.url.replace(/\/$/, "");
      const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };

      const payloadItems = items.map(item => {
          const cena = parseFloat(String(item["Cena bez DPH *"]).replace(",", ".")) || 0;
          const vat = parseFloat(item["DPH %"]) || 0;
          return {
              name: item["Názov *"] || item["Názov"] || "Neznáma položka",
              code: item["Kód"] ? String(item["Kód"]) : "",
              price: cena,
              vatRate: vat,
              unit: item["Merná jednotka"] || "ks",
              description: item["Popis"] || ""
          };
      });

      let successCount = 0;
      for (let i = 0; i < payloadItems.length; i += 200) {
          const batch = payloadItems.slice(i, i + 200);
          try {
              await axios.post(`${baseUrl}/warehouse-items/bulk-upsert`, { items: batch }, { headers });
              successCount += batch.length;
              await sleep(1500);
          } catch (err) {
              console.error(`Chyba pri dávke ${i}:`, err.response?.data);
              throw new Error(`Zlyhala dávka ${i} - ${batch.length} položiek.`);
          }
      }
      
      res.json({ success: true, message: `Úspešne synchronizovaných ${successCount} položiek do Fakturuj.si.` });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
});

// --- DOKUMENTY ---
const getFilePath = (id) => {
  const docsDir = path.join(dataDir, "documents");
  if (!fs.existsSync(docsDir)) return null;
  let file = fs.readdirSync(docsDir).find(f => f.endsWith(`_${id}.xml`) || f === `${id}.xml`);
  if (file) return path.join(docsDir, file);
  const years = fs.readdirSync(docsDir).filter(f => fs.statSync(path.join(docsDir, f)).isDirectory());
  for (const year of years) {
    const yearDir = path.join(docsDir, year);
    file = fs.readdirSync(yearDir).find(f => f.endsWith(`_${id}.xml`) || f === `${id}.xml`);
    if (file) return path.join(yearDir, file);
  }
  return null;
};

// --- GENEROVANIE UBL XML (Peppol BIS 3.0) ---
const generateUBLXML = (doc) => {
  const c = doc.companySnapshot || {};
  const cl = doc.clientSnapshot || {};
  
  const issueDate = doc.issueDate || new Date().toISOString().split("T")[0];
  const dueDate = doc.validUntil || issueDate;
  
  const parseAmount = (str) => {
    if (!str) return "0.00";
    return String(str).replace(/[^\d.,-]/g, "").replace(",", ".");
  };

  const taxExclusiveAmount = parseAmount(doc.summary?.subtotal || "0.00");
  const taxAmount = parseAmount(doc.summary?.vatTotal || "0.00");
  const taxInclusiveAmount = parseAmount(doc.summary?.grandTotal || "0.00");

  const vatRate = doc.items?.item?.[0]?.vat || "0";

  const ublObj = {
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    Invoice: {
      "@_xmlns": "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
      "@_xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
      "@_xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
      
      "cbc:CustomizationID": "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0",
      "cbc:ProfileID": "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0",
      "cbc:ID": doc.number || "Neznáme",
      "cbc:IssueDate": issueDate,
      "cbc:DueDate": dueDate,
      "cbc:InvoiceTypeCode": "380",
      "cbc:DocumentCurrencyCode": "EUR",
      
      "cac:AccountingSupplierParty": {
        "cac:Party": {
          "cac:PartyName": { "cbc:Name": c.name || "" },
          "cac:PostalAddress": {
            "cbc:StreetName": c.address || "",
            "cbc:CityName": c.city || "",
            "cbc:PostalZone": c.zip || "",
            "cac:Country": { "cbc:IdentificationCode": "SK" }
          },
          "cac:PartyTaxScheme": {
            "cbc:CompanyID": c.icDph || c.dic || "",
            "cac:TaxScheme": { "cbc:ID": "VAT" }
          },
          "cac:PartyLegalEntity": {
            "cbc:RegistrationName": c.name || "",
            "cbc:CompanyID": c.ico || ""
          }
        }
      },
      
      "cac:AccountingCustomerParty": {
        "cac:Party": {
          "cac:PartyName": { "cbc:Name": cl.name || "" },
          "cac:PostalAddress": {
            "cbc:StreetName": cl.address || "",
            "cbc:CityName": cl.city || "",
            "cbc:PostalZone": cl.zip || "",
            "cac:Country": { "cbc:IdentificationCode": "SK" }
          },
          "cac:PartyTaxScheme": {
            "cbc:CompanyID": cl.icDph || cl.dic || "",
            "cac:TaxScheme": { "cbc:ID": "VAT" }
          },
          "cac:PartyLegalEntity": {
            "cbc:RegistrationName": cl.name || "",
            "cbc:CompanyID": cl.ico || ""
          }
        }
      },
      
      "cac:PaymentMeans": {
        "cbc:PaymentMeansCode": "30",
        "cac:PayeeFinancialAccount": {
          "cbc:ID": c.iban || "",
          "cbc:Name": c.bankConnection || ""
        }
      },
      
      "cac:TaxTotal": {
        "cbc:TaxAmount": { "@_currencyID": "EUR", "#text": taxAmount },
        "cac:TaxSubtotal": {
          "cbc:TaxableAmount": { "@_currencyID": "EUR", "#text": taxExclusiveAmount },
          "cbc:TaxAmount": { "@_currencyID": "EUR", "#text": taxAmount },
          "cac:TaxCategory": {
            "cbc:ID": vatRate == "0" ? "Z" : "S",
            "cbc:Percent": vatRate,
            "cac:TaxScheme": { "cbc:ID": "VAT" }
          }
        }
      },
      
      "cac:LegalMonetaryTotal": {
        "cbc:LineExtensionAmount": { "@_currencyID": "EUR", "#text": taxExclusiveAmount },
        "cbc:TaxExclusiveAmount": { "@_currencyID": "EUR", "#text": taxExclusiveAmount },
        "cbc:TaxInclusiveAmount": { "@_currencyID": "EUR", "#text": taxInclusiveAmount },
        "cbc:PayableAmount": { "@_currencyID": "EUR", "#text": taxInclusiveAmount }
      }
    }
  };

  let ublItems = [];
  let items = doc.items?.item || [];
  if (!Array.isArray(items)) items = [items];

  items.forEach((item, index) => {
    const qty = parseFloat(item.quantity) || 1;
    const price = parseFloat(item.price) || 0;
    const lineTotal = (qty * price).toFixed(2);

    ublItems.push({
      "cac:InvoiceLine": {
        "cbc:ID": (index + 1).toString(),
        "cbc:InvoicedQuantity": { "@_unitCode": "C62", "#text": qty.toString() },
        "cbc:LineExtensionAmount": { "@_currencyID": "EUR", "#text": lineTotal },
        "cac:Item": {
          "cbc:Name": item.description || "Položka",
          "cac:ClassifiedTaxCategory": {
            "cbc:ID": vatRate == "0" ? "Z" : "S",
            "cbc:Percent": vatRate,
            "cac:TaxScheme": { "cbc:ID": "VAT" }
          }
        },
        "cac:Price": {
          "cbc:PriceAmount": { "@_currencyID": "EUR", "#text": price.toFixed(2) }
        }
      }
    });
  });

  ublObj.Invoice = { ...ublObj.Invoice, ...ublItems.reduce((acc, curr, i) => { acc[`cac:InvoiceLine_${i}`] = curr["cac:InvoiceLine"]; return acc; }, {}) };

  const builder = new XMLBuilder({ format: true, suppressEmptyNode: true, ignoreAttributes: false });
  return builder.build(ublObj);
};

app.get("/api/documents/:id/ubl", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
    
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    
    if (!doc.number.includes("PP") && !doc.number.includes("FA") && !doc.number.includes("VF") && !doc.number.includes("ZP")) {
        return res.status(400).json({ error: "UBL XML generujeme len pre faktúry (PP, FA, VF, ZP)." });
    }

    const ublString = generateUBLXML(doc);
    res.setHeader("Content-Type", "application/xml");
    res.setHeader("Content-Disposition", `attachment; filename="${doc.number}.xml"`);
    res.send(ublString);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/save-document", (req, res) => {
  try {
    const { type, data } = req.body;
    const issueDateStr = data.issueDate || new Date().toISOString().split("T")[0];
    const issueYear = issueDateStr.split("-")[0];
    const docsDir = path.join(dataDir, "documents", issueYear);
    if (!fs.existsSync(docsDir)) fs.mkdirSync(docsDir, { recursive: true });

    if (data.documentNumber) {
      const filePath = getFilePath(data.documentNumber);
      if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
      const parser = new XMLParser();
      const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
      if (jsonObj.document.isLocked === true || jsonObj.document.isLocked === "true") {
        return res.status(403).json({ error: "Dokument je zamknutý." });
      }
      const xmlObj = { document: { ...jsonObj.document, ...data, date: new Date().toISOString(), isLocked: jsonObj.document.isLocked } };
      delete xmlObj.document.documentNumber;
      fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build(xmlObj));
      return res.json({ success: true, documentNumber: data.documentNumber, updated: true });
    }

    const yearShort = issueYear.slice(-2);
    const companyId = data.companyId;
    let safeType = type === "FA" || type === "VF" ? "PP" : type;
    const prefix = `${yearShort}${safeType}`;
    let maxNum = 0;

    const baseDocsDir = path.join(dataDir, "documents");
    const allDirs = [baseDocsDir, ...fs.readdirSync(baseDocsDir).filter(f => fs.statSync(path.join(baseDocsDir, f)).isDirectory()).map(f => path.join(baseDocsDir, f))];
    
    allDirs.forEach(dir => {
        if(!fs.existsSync(dir)) return;
        fs.readdirSync(dir).filter(f => f.endsWith(".xml")).forEach(file => {
            try {
                const jsonObj = new XMLParser().parse(fs.readFileSync(path.join(dir, file), "utf8"));
                if (jsonObj.document && String(jsonObj.document.companyId) === String(companyId) && file.includes(prefix)) {
                    const numMatch = jsonObj.document.number.match(new RegExp(`${prefix}(\\d+)$`));
                    if (numMatch) {
                        const num = parseInt(numMatch[1]);
                        if (num > maxNum) maxNum = num;
                    }
                }
            } catch (e) {}
        });
    });

    const seqNum = (maxNum + 1).toString().padStart(3, "0");
    const documentNumber = `${prefix}${seqNum}`;
    const xmlObj = {
      document: {
        number: documentNumber,
        type: safeType === "CP" ? "Cenová ponuka" : safeType === "ZP" ? "Zálohová faktúra" : "Faktúra",
        date: new Date().toISOString(),
        isLocked: false,
        createdBy: req.session.user ? req.session.user.name : "Neznámy",
        ...data,
      },
    };

    const fileName = `${companyId}_${documentNumber}.xml`;
    fs.writeFileSync(path.join(docsDir, fileName), new XMLBuilder({ format: true }).build(xmlObj));
    res.json({ success: true, documentNumber: `${companyId}_${documentNumber}`, updated: false });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Nepodarilo sa uložiť dokument." });
  }
});

app.get("/api/documents", (req, res) => {
  try {
    const yearParam = req.query.year || "all"; 
    const baseDocsDir = path.join(dataDir, "documents");
    if (!fs.existsSync(baseDocsDir)) return res.json([]);
    
    let documents = [];
    const parser = new XMLParser();

    const processDir = (dirPath) => {
        if (!fs.existsSync(dirPath)) return;
        fs.readdirSync(dirPath).filter(f => f.endsWith(".xml")).forEach(file => {
            const doc = parser.parse(fs.readFileSync(path.join(dirPath, file), "utf8")).document;
            if (doc) {
                documents.push({
                    number: doc.number, type: doc.type, date: doc.issueDate || doc.date,
                    grandTotal: doc.summary?.grandTotal || "0.00 €", clientId: doc.clientId,
                    companyId: doc.companyId, isLocked: doc.isLocked === true || doc.isLocked === "true",
                    isPaid: doc.isPaid === true || doc.isPaid === "true", parentDocument: doc.parentDocument || null,
                    createdBy: doc.createdBy || "Neznámy"
                });
            }
        });
    };

    if (yearParam === "all") {
        processDir(baseDocsDir);
        fs.readdirSync(baseDocsDir).filter(f => fs.statSync(path.join(baseDocsDir, f)).isDirectory()).forEach(year => {
            processDir(path.join(baseDocsDir, year));
        });
    } else {
        processDir(path.join(baseDocsDir, yearParam));
    }

    documents.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || b.number.localeCompare(a.number));
    res.json(documents);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/documents/:id", (req, res) => {
  const filePath = getFilePath(req.params.id);
  if (!filePath) return res.status(404).json({ error: "Nenájdené" });
  res.json(new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document);
});

app.post("/api/documents/:id/paid", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    
    const parser = new XMLParser(); 
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    
    const isAdmin = (req.session.user && req.session.user.isAdmin) || req.body.adminPassword === process.env.ADMIN_PASSWORD;

    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true") && req.body.paid === false) {
      return res.status(403).json({ error: "Zaplatený doklad nemožno odomknúť bez administrátorského hesla." });
    }
    
    jsonObj.document.isPaid = req.body.paid;
    
    if (req.body.paid === true || req.body.paid === "true") {
      jsonObj.document.isLocked = true;
      
      const lockParentChain = (currentDoc) => {
        if (currentDoc.parentDocument) {
          const parentPath = getFilePath(currentDoc.parentDocument);
          if (parentPath) {
            const parentObj = parser.parse(fs.readFileSync(parentPath, "utf8"));
            if (parentObj.document.isLocked !== true && parentObj.document.isLocked !== "true") {
              parentObj.document.isLocked = true;
              fs.writeFileSync(parentPath, builder.build(parentObj));
              lockParentChain(parentObj.document);
            }
          }
        }
      };
      lockParentChain(jsonObj.document);
    }
    
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/documents/:id/lock", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const parser = new XMLParser(); const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    const isAdmin = (req.session.user && req.session.user.isAdmin) || req.body.adminPassword === process.env.ADMIN_PASSWORD;
    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true") && req.body.lock === false) {
      return res.status(403).json({ error: "Zaplatený doklad nemožno odomknúť bez administrátorského hesla." });
    }
    jsonObj.document.isLocked = req.body.lock;
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete("/api/documents/:id", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    
    const jsonObj = new XMLParser().parse(fs.readFileSync(filePath, "utf8"));
    
    if (jsonObj.document.isLocked === true || jsonObj.document.isLocked === "true") {
      return res.status(403).json({ error: "Dokument je zamknutý. Pre vymazanie ho najprv odomknite." });
    }
    
    const isAdmin = (req.session.user && req.session.user.isAdmin) || req.headers['x-admin-password'] === process.env.ADMIN_PASSWORD;
    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true")) {
      return res.status(403).json({ error: "Dokument je zaplatený. Pre vymazanie použite Administrátora." });
    }

    fs.unlinkSync(filePath);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==========================================
// --- ODOSLANIE DO FAKTURUJ.SI ---
// ==========================================
app.post("/api/push-to-fakturuj/:id", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
    
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    if (settings.testMode) return res.status(400).json({ error: "Ste v testovacom režime. Odoslanie je zablokované." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let items = doc.items?.item || [];
    if (!Array.isArray(items)) items = [items];
    const apiItems = items.map(item => ({
      name: item.description || "Položka",
      quantity: parseFloat(item.quantity) || 1,
      unit: item.unit || "ks",
      price: parseFloat(item.price) || 0,
      vatRate: parseFloat(item.vat) || 0
    }));

    const parseDate = (str) => str ? new Date(str).getTime() : Date.now();

    const payload = {
      companyId: apiConfig.fakturujCompanyId,
      currency: "EUR",
      paymentMethod: "BANK_TRANSFER",
      items: apiItems,
      issueDate: parseDate(doc.issueDate),
      dueDate: parseDate(doc.validUntil),
      deliveryDate: parseDate(doc.deliveryDate || doc.issueDate),
      note: doc.note || ""
    };
    
    if (settings.noPeppolSend === true) {
        payload.peppolHoldAutoSend = true;
    }
    
    const localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    const localClient = localClients.find(c => String(c.id) === String(doc.clientId));
    
    if (localClient && localClient.fakturujIds && localClient.fakturujIds.client) {
      payload.clientId = localClient.fakturujIds.client;
    } else {
      const cl = doc.clientSnapshot || {};
      payload.newClient = {
        companyName: cl.name,
        ico: cl.ico || undefined,
        dic: cl.dic || undefined,
        icDph: cl.icDph || undefined,
        email: cl.email || undefined,
        street: cl.address || undefined,
        city: cl.city || undefined,
        postalCode: cl.zip || undefined,
        countryCode: "SK"
      };
    }

    let endpoint = "/invoices";
    if (doc.number.includes("CP")) endpoint = "/quotations";
    else if (doc.number.includes("ZP")) endpoint = "/advance-invoices";

    const response = await axios.post(`${baseUrl}${endpoint}`, payload, { headers });
    const data = response.data;
    
    let msg = `Dokument bol úspešne odoslaný do Fakturuj.si!\nČíslo dokladu: ${data.number}\nOdkaz: ${data.url}`;

    if (req.body.sendToCustomer && endpoint === "/invoices") {
      try {
        await axios.post(`${baseUrl}/invoices/${data.id}/send`, {}, { headers });
        msg += `\n\nFaktúra bola úspešne odoslaná zákazníkovi e-mailom.`;
      } catch (sendErr) {
        msg += `\n\n(Nepodarilo sa odoslať e-mail zákazníkovi: ${sendErr.message})`;
      }
    }

    res.json({ success: true, message: msg });

  } catch (err) {
    const errMsg = err.response?.data ? JSON.stringify(err.response.data) : err.message;
    res.status(500).json({ error: `Chyba z Fakturuj.si: ${errMsg}` });
  }
});

app.listen(PORT, () => console.log(`Server beží na http://localhost:${PORT}`));