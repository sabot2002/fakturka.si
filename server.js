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
    saveUninitialized: true,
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
  docColorCP: "#28a745", docColorZP: "#0056b3", docColorPP: "#dc3545", perCompany: {}, users: {}
};
if (!fs.existsSync(settingsPath)) fs.writeFileSync(settingsPath, JSON.stringify(defaultSettings, null, 2));

// --- POMOCNÁ FUNKCIA PRE API ---
const getApiConfig = (companyId) => {
    const specificUrl = process.env[`API_URL_COMPANY_${companyId}`];
    const specificKey = process.env[`API_KEY_COMPANY_${companyId}`];
    const globalUrl = process.env.FAKTURUJ_API_URL;
    const globalKey = process.env.FAKTURUJ_API_KEY;
    const isDisabled = (val) => val === "none" || val === "disabled";

    if (isDisabled(specificUrl) || isDisabled(specificKey)) return null;
    if (specificUrl && specificKey) return { url: specificUrl, key: specificKey };
    if (isDisabled(globalUrl) || isDisabled(globalKey)) return null;
    return { url: globalUrl || null, key: globalKey || null };
};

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
    } catch (e) {
      console.error("Nepodarilo sa aktualizovať session z nastavení", e);
    }
  }
  res.json({ loggedIn: !!req.session.loggedIn, user: req.session.user || null });
});

app.post("/api/auth/verify-admin", (req, res) => {
  const { password } = req.body;
  if (password === process.env.ADMIN_PASSWORD) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, message: "Nesprávne admin heslo." });
  }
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

app.get("/api/company-api/:companyId", (req, res) => {
  const config = getApiConfig(req.params.companyId);
  res.json({ apiKey: config ? config.key : null, apiUrl: config ? config.url : null });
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
// NOVÉ: Endpoint na vymazanie klienta
app.delete("/api/clients/:id", (req, res) => {
  try {
    let clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    clients = clients.filter(c => String(c.id) !== String(req.params.id));
    fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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

// ==========================================
// --- SYNCHRONIZÁCIA S FAKTURUJ.SI ---
// ==========================================

app.post("/api/sync/clients", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    
    if (!apiConfig) {
      return res.status(400).json({ error: "Pre túto firmu nie je nastavené API alebo je vypnuté." });
    }

    const fakturujCompanyId = process.env.FAKTURUJ_COMPANY_ID;
    if (!fakturujCompanyId) {
        return res.status(400).json({ error: "Chýba FAKTURUJ_COMPANY_ID v .env súbore." });
    }

    const isTestMode = JSON.parse(fs.readFileSync(settingsPath, "utf8")).testMode;
    if (isTestMode) {
      return res.json({ success: true, message: "Testovací režim: Odoslanie kontaktov do Fakturuj.si bolo zablokované. Simulácia prebehla úspešne." });
    }

    const clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    let successCount = 0;
    let errors = [];

    for (const client of clients) {
        try {
            // Presná štruktúra podľa dokumentácie Fakturuj.si
            const payload = {
                companyId: fakturujCompanyId, // ID firmy z Fakturuj.si
                companyName: client.name,     // Namiesto "name"
                ico: client.ico || "",
                dic: client.dic || "",
                icDph: client.icDph || "",
                email: "", // Ak by ste mali email, doplňte
                street: client.address || "",
                city: client.city || "",
                postalCode: client.zip || "", // Namiesto "zip"
                country: {
                    name: "Slovakia",
                    countryCode: "SK"
                }
            };

            const baseUrl = apiConfig.url.replace(/\/$/, "");
            const contactsEndpoint = `${baseUrl}/clients`; // Správny endpoint

            await axios.post(contactsEndpoint, payload, {
                headers: { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" }
            });
            successCount++;
        } catch (err) {
            const exactError = err.response?.data ? JSON.stringify(err.response.data) : err.message;
            console.error(`Chyba pri odosielaní klienta ${client.name}:`, exactError);
            errors.push(`${client.name} (${exactError})`);
        }
    }

    if (errors.length > 0) {
        res.json({ success: false, message: `Synchronizovaných ${successCount} kontaktov. Chyby pri: ${errors.join(", ")}` });
    } else {
        res.json({ success: true, message: `Úspešne synchronizovaných ${successCount} kontaktov.` });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/sync/items", async (req, res) => {
    try {
      const { companyId } = req.body;
      const apiConfig = getApiConfig(companyId);
      
      if (!apiConfig) {
        return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });
      }
  
      const isTestMode = JSON.parse(fs.readFileSync(settingsPath, "utf8")).testMode;
      if (isTestMode) {
        return res.json({ success: true, message: "Testovací režim: Odoslanie cenníka do Fakturuj.si bolo zablokované." });
      }
  
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      let fileName = "sablona-sklad.xlsx";
      if (companyId && settings.perCompany && settings.perCompany[companyId]) {
        fileName = settings.perCompany[companyId].itemsFileName || "sablona-sklad.xlsx";
      }
  
      const filePath = path.join(__dirname, fileName);
      if (!fs.existsSync(filePath)) throw new Error(`Súbor "${fileName}" sa nenašiel.`);
      
      const workbook = xlsx.readFile(filePath);
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const items = xlsx.utils.sheet_to_json(worksheet);
      let successCount = 0;
      let errors = [];
  
      for (const item of items) {
          try {
              const cena = parseFloat(String(item["Cena bez DPH *"]).replace(",", ".")) || 0;
              const vat = parseFloat(item["DPH %"]) || 0;
              
              const payload = {
                  name: item["Názov *"] || item["Názov"] || "Neznáma položka",
                  code: item["Kód"] ? String(item["Kód"]) : "",
                  price: cena,
                  vat_rate: vat,
                  unit: item["Merná jednotka"] || "ks",
                  description: item["Popis"] || ""
              };
  
              const baseUrl = apiConfig.url.replace(/\/$/, ""); // Odstráni lomítko na konci, ak tam je
const contactsEndpoint = baseUrl.endsWith("/api/v2") ? `${baseUrl}/contacts` : `${baseUrl}/api/v2/contacts`;

await axios.post(contactsEndpoint, payload, {
    headers: { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" }
});
              successCount++;
          } catch (err) {
              const exactError = err.response?.data ? JSON.stringify(err.response.data) : err.message;
              console.error(`Chyba pri odosielaní položky ${item["Názov *"]}:`, exactError);
              errors.push(`${item["Názov *"]} (${exactError})`);
          }
      }
  
      if (errors.length > 0) {
        res.json({ success: false, message: `Synchronizovaných ${successCount} položiek. Chyby pri: ${errors.slice(0, 3).join(", ")}...` });
      } else {
        res.json({ success: true, message: `Úspešne synchronizovaných ${successCount} položiek.` });
      }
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

app.listen(PORT, () => console.log(`Server beží na http://localhost:${PORT}`));