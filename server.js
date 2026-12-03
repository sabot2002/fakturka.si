require("dotenv").config();
const crypto = require("crypto");
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "tajny_kluc_pre_sifrovanie_hesiel_123";
const IV_LENGTH = 16;

function encryptText(text) {
    if (!text || text === "********") return text;
    let iv = crypto.randomBytes(IV_LENGTH);
    let cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(ENCRYPTION_KEY.padEnd(32).slice(0, 32)), iv);
    let encrypted = cipher.update(text);
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    return iv.toString("hex") + ":" + encrypted.toString("hex");
}

function decryptText(text) {
    if (!text || !text.includes(":")) return text;
    try {
        let textParts = text.split(":");
        let iv = Buffer.from(textParts.shift(), "hex");
        let encryptedText = Buffer.from(textParts.join(":"), "hex");
        let decipher = crypto.createDecipheriv("aes-256-cbc", Buffer.from(ENCRYPTION_KEY.padEnd(32).slice(0, 32)), iv);
        let decrypted = decipher.update(encryptedText);
        decrypted = Buffer.concat([decrypted, decipher.final()]);
        return decrypted.toString();
    } catch (e) { return text; }
}
const express = require("express");
const session = require("express-session");
const path = require("path");
const fs = require("fs");
const xlsx = require("xlsx");
const multer = require("multer");
const { XMLBuilder, XMLParser } = require("fast-xml-parser");
const axios = require("axios");
const nodemailer = require("nodemailer");
const app = express();
const PORT = process.env.PORT || 8080;
const puppeteer = require("puppeteer");
const upload = multer({ storage: multer.memoryStorage() });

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
  docColorCP: "#28a745", docColorZP: "#0056b3", docColorPP: "#dc3545", 
  perCompany: {}, 
  users: {}
};
if (!fs.existsSync(settingsPath)) fs.writeFileSync(settingsPath, JSON.stringify(defaultSettings, null, 2));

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

// --- NASTAVENIA A SYSTÉM ---
app.get("/api/system/users", (req, res) => {
  const keys = Object.keys(process.env).filter(k => k.startsWith("USER_") && k.endsWith("_PASSWORD"));
  res.json(keys.map(k => k.replace("_PASSWORD", "")));
});

app.get("/api/settings", (req, res) => {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    if (settings.perCompany) {
        for (let compId in settings.perCompany) {
            if (settings.perCompany[compId].smtpPass && settings.perCompany[compId].smtpPass !== "********") {
                settings.perCompany[compId].smtpPass = "********"; // Z bezpečnostných dôvodov posielame len hviezdičky
            }
        }
    }
    res.json(settings);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/settings", (req, res) => {
  try {
    const newSettings = req.body;
    const existingSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const isAdminSession = req.session.user && req.session.user.isAdmin;
    const isAdminPassword = newSettings.adminPassword && newSettings.adminPassword === process.env.ADMIN_PASSWORD;
    
    // OPRAVA: noPeppolSend a testMode sú teraz perCompany, netreba globálnu kontrolu
    delete newSettings.adminPassword;
    // Zašifrujeme SMTP heslo, ak bolo zmenené
    if (newSettings.perCompany) {
        for (let compId in newSettings.perCompany) {
            const cSet = newSettings.perCompany[compId];
            if (cSet.smtpPass && cSet.smtpPass !== "********") {
                cSet.smtpPass = encryptText(cSet.smtpPass);
            } else if (cSet.smtpPass === "********") {
                // Ak prišli hviezdičky, znamená to, že heslo nechceme zmeniť, vytiahneme staré zo súboru
                const oldSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
                cSet.smtpPass = oldSettings.perCompany?.[compId]?.smtpPass || "";
            }
        }
    }
    fs.writeFileSync(settingsPath, JSON.stringify(newSettings, null, 2));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- SKLAD ---
app.get("/api/items", (req, res) => {
  try {
    let items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    let changed = false;
    
    // Zistíme, či každá položka má unikátne _id (potrebné pre editáciu)
    items = items.map((item, i) => {
       if (!item._id) { 
           item._id = Date.now().toString() + i; 
           changed = true; 
       }
       return item;
    });
    
    if (changed) fs.writeFileSync(itemsPath, JSON.stringify(items, null, 2));
    res.json(items);
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post("/api/items", (req, res) => {
  try {
    let items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    const newItem = req.body;
    const code = String(newItem["Kód"] || "").trim();

    // KONTROLA DUPLICITY
    if (code && items.some(i => String(i["Kód"] || "").trim() === code)) {
        return res.status(400).json({ error: "Položka s týmto kódom už existuje!" });
    }

    newItem._id = Date.now().toString();
    newItem.localChanged = true; 
    items.push(newItem);
    fs.writeFileSync(itemsPath, JSON.stringify(items, null, 2));
    res.json({ success: true, item: newItem });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.put("/api/items/:id", (req, res) => {
  try {
    let items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    const index = items.findIndex(i => String(i._id) === String(req.params.id));
    
    if (index !== -1) {
      const code = String(req.body["Kód"] || "").trim();
      
      // KONTROLA DUPLICITY (okrem seba samého)
      if (code && items.some((i, idx) => idx !== index && String(i["Kód"] || "").trim() === code)) {
          return res.status(400).json({ error: "Iná položka s týmto kódom už existuje!" });
      }

      items[index] = { ...items[index], ...req.body, localChanged: true };
      fs.writeFileSync(itemsPath, JSON.stringify(items, null, 2));
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Položka sa nenašla." });
    }
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.delete("/api/items/:id", (req, res) => {
  try {
    let items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    items = items.filter(i => String(i._id) !== String(req.params.id));
    fs.writeFileSync(itemsPath, JSON.stringify(items, null, 2));
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get("/api/items/download", (req, res) => {
  try {
    // Načítame položky z JSONu
    const items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    
    // Vytvoríme Excel hárky z JSON dát
    const ws = xlsx.utils.json_to_sheet(items);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Sklad");
    
    // Vygenerujeme binárny buffer
    const buf = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    
    // Odošleme ako súbor na stiahnutie
    res.setHeader("Content-Disposition", 'attachment; filename="sablona-sklad.xlsx"');
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buf);
  } catch (error) { 
    res.status(500).send("Chyba pri exporte do Excelu: " + error.message); 
  }
});

app.post("/api/items/upload", upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Nebol nahratý žiadny súbor." });
    
    // Načítame Excel priamo z pamäte (buffer)
    const workbook = xlsx.read(req.file.buffer, { type: "buffer" });
    const rawItems = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    
    // Prevedieme do čistého JSON formátu (takého, aký používa aplikácia)
    const cleanItems = rawItems.map(item => {
      const clean = {};
      for (let key in item) {
        if (item.hasOwnProperty(key)) clean[key.trim()] = item[key];
      }
      return {
        "Kód": clean["Kód"] || "",
        "Názov *": clean["Názov *"] || clean["Názov"] || "",
        "Merná jednotka": clean["Merná jednotka"] || "ks",
        "Cena bez DPH *": clean["Cena bez DPH *"] || 0,
        "DPH %": clean["DPH %"] || 0
      };
    });

    // Prepíšeme JSON súbor novými dátami z Excelu
    fs.writeFileSync(itemsPath, JSON.stringify(cleanItems, null, 2));
    
    res.json({ success: true, message: `Súbor bol úspešne naimportovaný. V systéme je teraz ${cleanItems.length} položiek.` });
  } catch (error) { 
    res.status(500).json({ error: "Chyba pri nahrávaní súboru: " + error.message }); 
  }
});

// --- KLIENTI A FIRMY ---
const clientsPath = path.join(dataDir, "clients.json");
const companiesPath = path.join(dataDir, "companies.json");
const itemsPath = path.join(dataDir, "items.json");
if (!fs.existsSync(itemsPath)) fs.writeFileSync(itemsPath, "[]");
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
    let years = new Set([new Date().getFullYear().toString()]);
    fs.readdirSync(baseDocsDir).forEach(f => {
      if (fs.statSync(path.join(baseDocsDir, f)).isDirectory() && /^\d{4}$/.test(f)) years.add(f);
    });
    res.json(Array.from(years).sort((a, b) => b - a));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- ULOŽENIE DOKUMENTU SO ZÁMKOM DODÁVATEĽA ---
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
      if (String(jsonObj.document.companyId) !== String(data.companyId)) {
          return res.status(403).json({ error: "Dodávateľa (firmu) nie je možné zmeniť pri už uloženom dokumente." });
      }

      const xmlObj = { document: { ...jsonObj.document, ...data, date: new Date().toISOString(), isLocked: jsonObj.document.isLocked } };
      delete xmlObj.document.documentNumber;
      fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build(xmlObj));
      return res.json({ success: true, documentNumber: data.documentNumber, updated: true });
    }

    let safeType = type === "FA" || type === "VF" ? "PP" : type;
    const companyId = data.companyId;
    
    // NOVÉ: Získanie nastavení pre číslovanie
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const cSet = settings.perCompany?.[companyId] || {};
    const typeKey = safeType.toLowerCase(); // cp, zp, pp
    const formatConfig = cSet[`numbering_${typeKey}`] || { format: "YYCCCC", prefix: safeType };
    
    const prefix = formatConfig.prefix || "";
    let format = formatConfig.format || "YYCCCC";

    // Nahradenie dátumových tokenov
    const dateObj = new Date(issueDateStr);
    const yearFull = dateObj.getFullYear().toString();
    const yearShort = yearFull.slice(-2);
    const month = String(dateObj.getMonth() + 1).padStart(2, "0");
    const day = String(dateObj.getDate()).padStart(2, "0");

    let resolvedFormat = format
        .replace(/YYYY/g, yearFull)
        .replace(/YY/g, yearShort)
        .replace(/MM/g, month)
        .replace(/DD/g, day);

    // Zistenie poradového čísla (CCCC)
    const counterMatch = resolvedFormat.match(/C+/);
    let counterPrefix = resolvedFormat;
    let counterLength = 3;
    let counterSuffix = "";

    if (counterMatch) {
        const counterStr = counterMatch[0];
        counterLength = counterStr.length;
        const idx = resolvedFormat.indexOf(counterStr);
        counterPrefix = resolvedFormat.substring(0, idx);
        counterSuffix = resolvedFormat.substring(idx + counterLength);
    } else {
        resolvedFormat += "CCC";
    }

    let maxNum = 0;
    const baseDocsDir = path.join(dataDir, "documents");
    const allDirs = [baseDocsDir, ...fs.readdirSync(baseDocsDir).filter(f => fs.statSync(path.join(baseDocsDir, f)).isDirectory()).map(f => path.join(baseDocsDir, f))];
    
    const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escapeRegExp(prefix)}${escapeRegExp(counterPrefix)}(\\d{${counterLength}})${escapeRegExp(counterSuffix)}$`);

    allDirs.forEach(dir => {
        if(!fs.existsSync(dir)) return;
        fs.readdirSync(dir).filter(f => f.endsWith(".xml")).forEach(file => {
            try {
                const jsonObj = new XMLParser().parse(fs.readFileSync(path.join(dir, file), "utf8"));
                if (jsonObj.document && String(jsonObj.document.companyId) === String(companyId)) {
                    const match = String(jsonObj.document.number).match(regex);
                    if (match) {
                        const num = parseInt(match[1]);
                        if (num > maxNum) maxNum = num;
                    }
                }
            } catch (e) {}
        });
    });

    const seqNum = (maxNum + 1).toString().padStart(counterLength, "0");
    const documentNumber = `${prefix}${counterPrefix}${seqNum}${counterSuffix}`;
    
    // Nahradenie lomítok, aby sa nevytvárali podpriečinky v súborovom systéme
    const safeFileName = documentNumber.replace(/\//g, "-");

    const xmlObj = {
      document: { 
        number: documentNumber, 
        docType: safeType, // NOVÉ: Uložíme si skutočný typ (CP, ZP, PP) pre frontend
        type: safeType === "CP" ? "Cenová ponuka" : safeType === "ZP" ? "Zálohová faktúra" : "Faktúra", 
        date: new Date().toISOString(), 
        isLocked: false, 
        createdBy: req.session.user ? req.session.user.name : "Neznámy", 
        ...data 
      }
    };

    const fileName = `${companyId}_${safeFileName}.xml`;
    fs.writeFileSync(path.join(docsDir, fileName), new XMLBuilder({ format: true }).build(xmlObj));
    res.json({ success: true, documentNumber: `${companyId}_${documentNumber}`, updated: false });
  } catch (error) { res.status(500).json({ error: "Nepodarilo sa uložiť dokument." }); }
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
                    number: doc.number, 
                    docType: doc.docType || (doc.number.includes("PP") ? "PP" : doc.number.includes("ZP") ? "ZP" : "CP"), // OPRAVA PRE SPÄTNÚ KOMPATIBILITU
                    type: doc.type, 
                    date: doc.issueDate || doc.date, 
                    createdAt: doc.date,
                    grandTotal: doc.summary?.grandTotal || "0.00 €", clientId: doc.clientId, companyId: doc.companyId, 
                    isLocked: doc.isLocked === true || doc.isLocked === "true", isPaid: doc.isPaid === true || doc.isPaid === "true", 
                    parentDocument: doc.parentDocument || null, createdBy: doc.createdBy || "Neznámy", 
                    remoteStatus: doc.remoteStatus || "CREATED" 
                });
            }
        });
    };

    if (yearParam === "all") {
        processDir(baseDocsDir);
        fs.readdirSync(baseDocsDir).filter(f => fs.statSync(path.join(baseDocsDir, f)).isDirectory()).forEach(year => { processDir(path.join(baseDocsDir, year)); });
    } else { processDir(path.join(baseDocsDir, yearParam)); }

    documents.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || b.number.localeCompare(a.number));
    res.json(documents);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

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

app.get("/api/documents/:id", (req, res) => {
  const filePath = getFilePath(req.params.id);
  if (!filePath) return res.status(404).json({ error: "Nenájdené" });
  res.json(new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document);
});

app.post("/api/documents/:id/paid", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const parser = new XMLParser(); const builder = new XMLBuilder({ format: true });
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

app.post("/api/documents/:id/state", async (req, res) => {
  try {
    const { state } = req.body;
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    
    const parser = new XMLParser(); 
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    
    // Ak je dokument prepojený s Fakturuj.si, pošleme zmenu aj tam
    if (jsonObj.document.remoteId && (jsonObj.document.number.includes("CP") || jsonObj.document.docType === "CP")) {
        const apiConfig = getApiConfig(jsonObj.document.companyId);
        if (apiConfig) {
            const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
            const baseUrl = apiConfig.url.replace(/\/$/, "");
            await axios.patch(`${baseUrl}/quotations/state`, { 
                quotationId: jsonObj.document.remoteId, 
                state: state 
            }, { headers });
        }
    }
    
    // Uložíme nový stav lokálne
    jsonObj.document.remoteStatus = state;
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


app.delete("/api/documents/:id", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    const jsonObj = new XMLParser().parse(fs.readFileSync(filePath, "utf8"));
    if (jsonObj.document.isLocked === true || jsonObj.document.isLocked === "true") {
      return res.status(403).json({ error: "Dokument je zamknutý." });
    }
    const isAdmin = (req.session.user && req.session.user.isAdmin) || req.headers['x-admin-password'] === process.env.ADMIN_PASSWORD;
    if (!isAdmin && (jsonObj.document.isPaid === true || jsonObj.document.isPaid === "true")) {
      return res.status(403).json({ error: "Dokument je zaplatený. Pre vymazanie použite Administrátora." });
    }
    fs.unlinkSync(filePath);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- SYNCHRONIZÁCIA S NÁHĽADOM (DIFF) ---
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

    let conflicts = [], newFromRemote = [], newFromLocal = [];

    for (const remote of remoteClients) {
      let local = localClients.find(c => 
          (c.fakturujIds && c.fakturujIds[companyId] && Object.values(c.fakturujIds[companyId]).includes(remote._id)) || 
          (remote.ico && c.ico === remote.ico) || (remote.dic && c.dic === remote.dic)
      );

      if (local) {
        let diffs = {};
        let rPhone = remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "";
        let rFields = { name: remote.companyName || "", ico: remote.ico || "", dic: remote.dic || "", icDph: remote.icDph || "", email: remote.email || "", phone: rPhone, address: remote.street || "", city: remote.city || "", zip: remote.postalCode || "", iban: remote.iban || "", swift: remote.swift || "" };
        let lFields = { name: local.name || "", ico: local.ico || "", dic: local.dic || "", icDph: local.icDph || "", email: local.email || "", phone: local.phone || "", address: local.address || "", city: local.city || "", zip: local.zip || "", iban: local.iban || "", swift: local.swift || "" };

        for (let key in rFields) {
          if (rFields[key] !== lFields[key]) diffs[key] = { local: lFields[key], remote: rFields[key] };
        }
        if (Object.keys(diffs).length > 0) conflicts.push({ id: local.id, remoteId: remote._id, name: local.name, diffs });
      } else {
        newFromRemote.push({ name: remote.companyName, ico: remote.ico, email: remote.email, phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "", remoteId: remote._id, role: remote.clientType === "SUPPLIER" ? "supplier" : "client" });
      }
    }

      localClients.forEach(local => {
        if (!local.roles) return;
        local.roles.forEach(role => {
            const foundRemote = remoteClients.find(r => {
                const typeMatches = (role === "supplier" && r.clientType === "SUPPLIER")
                                 || (role === "client" && r.clientType !== "SUPPLIER");
                const identMatches = (r.ico && local.ico && String(r.ico).trim() === String(local.ico).trim())
                                  || (r.dic && local.dic && String(r.dic).trim() === String(local.dic).trim())
                                  || (r.companyName && local.name && r.companyName.toLowerCase() === local.name.toLowerCase());
                return typeMatches && identMatches;
            });
            if (!foundRemote) newFromLocal.push({ id: local.id, name: local.name, role });
        });
    });

    res.json({ success: true, conflicts, newFromRemote, newFromLocal });
  } catch (err) { res.status(500).json({ error: err.message }); }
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

      const apiType = local.roles.includes("supplier") ? "SUPPLIER" : "CLIENT";
      const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
      if (local.ico) payload.ico = local.ico; if (local.dic) payload.dic = local.dic; if (local.icDph) payload.icDph = local.icDph;
      if (local.email) payload.email = local.email; if (local.address) payload.street = local.address; if (local.city) payload.city = local.city;
      if (local.zip) payload.postalCode = local.zip; if (local.iban) payload.iban = local.iban.replace(/\s+/g, ''); if (local.swift) payload.swift = local.swift.trim().toUpperCase();
      if (local.defaultNote) payload.note = local.defaultNote;
      if (local.phone) {
        const clean = local.phone.replace(/\D/g, '');
        if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
      }

      try {
        if (item.remoteId) await axios.patch(`${baseUrl}/clients/${item.remoteId}`, payload, { headers });
        else await axios.post(`${baseUrl}/clients`, payload, { headers });
        await sleep(800);
      } catch (err) { pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`); }
    }

    for (const nc of importedClients) {
      if (!localClients.find(c => c.ico === nc.ico && c.name === nc.name)) {
        localClients.push({ id: Date.now().toString(), roles: [nc.role], name: nc.name, ico: nc.ico, email: nc.email, phone: nc.phone, fakturujIds: { [companyId]: { [nc.role]: nc.remoteId } } });
      }
    }

    if (exportedClients && exportedClients.length > 0) {
        for (const ec of exportedClients) {
            let local = localClients.find(c => String(c.id) === String(ec.id));
            if (!local) continue;
            const apiType = ec.role === "supplier" ? "SUPPLIER" : "CLIENT";
            const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
            if (local.ico) payload.ico = local.ico; if (local.dic) payload.dic = local.dic; if (local.icDph) payload.icDph = local.icDph;
            if (local.email) payload.email = local.email; if (local.address) payload.street = local.address; if (local.city) payload.city = local.city;
            if (local.zip) payload.postalCode = local.zip; if (local.iban) payload.iban = local.iban.replace(/\s+/g, ''); if (local.swift) payload.swift = local.swift.trim().toUpperCase();
            if (local.defaultNote) payload.note = local.defaultNote;
            if (local.phone) {
                const clean = local.phone.replace(/\D/g, '');
                if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
            }
            try {
                const postRes = await axios.post(`${baseUrl}/clients`, payload, { headers });
                const newId = postRes.data.id || postRes.data._id || postRes.data.data?.id || postRes.data.data?._id;
                if (newId) { if (!local.fakturujIds) local.fakturujIds = {}; if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {}; local.fakturujIds[companyId][ec.role] = newId; }
                await sleep(800);
            } catch (err) { pushErrors.push(`${local.name} (${err.response?.data ? JSON.stringify(err.response.data) : err.message})`); }
        }
    }

    fs.writeFileSync(clientsPath, JSON.stringify(localClients, null, 2));
    res.json({ success: true, message: `Zmeny boli uložené. ${pushErrors.length > 0 ? 'Chyby: ' + pushErrors.join(', ') : ''}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
 
// --- RÝCHLA SYNCHRONIZÁCIA (bez náhľadu) ---
app.post("/api/sync/clients", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    
    // OPRAVA: Vrátené na limit=100, aby API nehádzalo 400 Bad Request
    const remoteRes = await axios.get(`${baseUrl}/clients?limit=100`, { headers });
    const remoteClients = remoteRes.data.data || [];

    let created = 0, imported = 0, errors = [];

    // 1) Push all local clients that are missing in remote
    for (const local of localClients) {
      if (!local.roles) continue;
      for (const role of local.roles) {
        // Namiesto spoliehania sa na lokálne ID, overíme reálnu existenciu v remote
        const foundRemote = remoteClients.find(r => {
            const typeMatches = (role === "supplier" && r.clientType === "SUPPLIER")
                             || (role === "client" && r.clientType !== "SUPPLIER");
            const identMatches = (r.ico && local.ico && String(r.ico).trim() === String(local.ico).trim())
                              || (r.dic && local.dic && String(r.dic).trim() === String(local.dic).trim())
                              || (r.companyName && local.name && r.companyName.toLowerCase() === local.name.toLowerCase());
            return typeMatches && identMatches;
        });

        if (foundRemote) {
            // Ak existuje, len si lokálne uložíme správne ID (pre budúce použitie)
            if (!local.fakturujIds) local.fakturujIds = {};
            if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {};
            local.fakturujIds[companyId][role] = foundRemote._id;
            continue;
        }

        const apiType = role === "supplier" ? "SUPPLIER" : "CLIENT";
        const payload = { companyId: apiConfig.fakturujCompanyId, companyName: local.name, clientType: apiType, countryObject: { countryCode: "SK", name: "Slovensko" } };
        if (local.ico) payload.ico = local.ico;
        if (local.dic) payload.dic = local.dic;
        if (local.icDph) payload.icDph = local.icDph;
        if (local.email) payload.email = local.email;
        if (local.address) payload.street = local.address;
        if (local.city) payload.city = local.city;
        if (local.zip) payload.postalCode = local.zip;
        if (local.iban) payload.iban = local.iban.replace(/\s+/g, "");
        if (local.swift) payload.swift = local.swift.trim().toUpperCase();
        if (local.defaultNote) payload.note = local.defaultNote;
        if (local.phone) {
          const clean = local.phone.replace(/\D/g, "");
          if (clean.length > 0) payload.phoneNumber = { prefix: clean.length > 9 ? clean.substring(0, clean.length - 9) : "421", value: clean.length > 9 ? clean.substring(clean.length - 9) : clean };
        }
                try {
          let response;
          try {
            response = await axios.post(`${baseUrl}/clients`, payload, { headers });
          } catch (err) {
            if (err.response && err.response.status === 429) {
              const waitTime = parseInt(err.response.headers['retry-after'] || "15") * 1000;
              console.log(`Rate limit (klienti). Čakám ${waitTime}ms...`);
              await sleep(waitTime);
              response = await axios.post(`${baseUrl}/clients`, payload, { headers }); // Skúsime znova po čakaní
            } else {
              throw err;
            }
          }

          // ULOŽENIE ID (toto ti chýbalo)
          const newId = response.data.id || response.data._id || response.data.data?.id || response.data.data?._id;
          if (newId) {
            if (!local.fakturujIds) local.fakturujIds = {};
            if (!local.fakturujIds[companyId]) local.fakturujIds[companyId] = {};
            local.fakturujIds[companyId][role] = newId;
            created++;
          }
          await sleep(800);
        } catch (err) {
          errors.push(`${local.name}/${role}: ${err.response?.data ? JSON.stringify(err.response.data) : err.message}`);
        }
      }
    }

    // 2) Import clients that exist remotely but not locally
    for (const remote of remoteClients) {
      const alreadyLocal = localClients.find(c =>
        (c.fakturujIds?.[companyId] && Object.values(c.fakturujIds[companyId]).includes(remote._id)) ||
        (remote.ico && c.ico && String(remote.ico).trim() === String(c.ico).trim()) ||
        (remote.dic && c.dic && String(remote.dic).trim() === String(c.dic).trim()) ||
        (remote.companyName && c.name && remote.companyName.toLowerCase() === c.name.toLowerCase())
      );
      if (alreadyLocal) continue;
      const role = remote.clientType === "SUPPLIER" ? "supplier" : "client";
      localClients.push({
        id: Date.now().toString() + Math.floor(Math.random() * 1000),
        roles: [role],
        name: remote.companyName || "",
        ico: remote.ico || "", dic: remote.dic || "", icDph: remote.icDph || "",
        email: remote.email || "", address: remote.street || "", city: remote.city || "",
        zip: remote.postalCode || "", iban: remote.iban || "", swift: remote.swift || "",
        phone: remote.phoneNumber ? `+${remote.phoneNumber.prefix}${remote.phoneNumber.value}` : "",
        fakturujIds: { [companyId]: { [role]: remote._id } }
      });
      imported++;
    }

    fs.writeFileSync(clientsPath, JSON.stringify(localClients, null, 2));
    res.json({ success: true, message: `Synchronizácia hotová. Vytvorených: ${created}, importovaných: ${imported}.${errors.length ? " Chyby: " + errors.join("; ") : ""}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Pomocná funkcia na bezpečné stiahnutie položiek z API
async function fetchRemoteItems(baseUrl, companyId, headers) {
    let remoteItems = [];
    let offset = 0, fetchMore = true;
    while (fetchMore) {
      const rRes = await axios.get(`${baseUrl}/warehouse-items?companyId=${companyId}&limit=100&offset=${offset}`, { headers });
      let data = [];
      if (rRes.data && Array.isArray(rRes.data.data)) data = rRes.data.data;
      else if (rRes.data && Array.isArray(rRes.data)) data = rRes.data;
      else if (rRes.data && Array.isArray(rRes.data.items)) data = rRes.data.items;
      
      if (data.length > 0) { remoteItems = remoteItems.concat(data); offset += 100; }
      if (data.length < 100) fetchMore = false;
      await sleep(500);
    }
    return remoteItems;
}

// 1. OBOJSMERNÁ SYNCHRONIZÁCIA
app.post("/api/sync/items/sync", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localItems = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    let remoteMap = {};
    remoteItems.forEach(r => { if (r.code) remoteMap[r.code] = r; });

    let created = 0, updated = 0, pulled = 0, errors = [];

    for (let i = 0; i < localItems.length; i++) {
        const localItem = localItems[i];
        const code = String(localItem["Kód"] || "").trim();
        if (!code) continue;

        const remote = remoteMap[code];
        if (remote) {
            if (localItem.localChanged) {
                // LOKÁLNA ZMENA -> Odoslať do Fakturuj.si
                let priceObj = {}, vatObj = {};
                if (localItem["Ceny"]) {
                    for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
                }
                const payloadPatch = { name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", price: priceObj, vatRate: vatObj };
                try { 
                    await axios.patch(`${baseUrl}/warehouse-items/${remote._id || remote.id}`, payloadPatch, { headers }); 
                    updated++;
                    localItems[i].localChanged = false; // Reset flagu
                } catch (e) { errors.push(`Update ${code}: ${e.message}`); }
                await sleep(700);
            } else {
                // ŽIADNA LOKÁLNA ZMENA -> Stiahnuť z Fakturuj.si (prepísať lokálne)
                let ceny = {};
                if (remote.price) { for (let curr in remote.price) { ceny[curr] = { price: remote.price[curr], vatRate: (remote.vatRate && remote.vatRate[curr]) ? remote.vatRate[curr] : 0 }; } }
                
                localItems[i]["Názov *"] = remote.name || "";
                localItems[i]["Popis"] = remote.description || "";
                localItems[i]["Merná jednotka"] = remote.unit || "ks";
                localItems[i]["Množstvo na sklade"] = remote.stock || 0;
                localItems[i]["Minimálna zásoba"] = remote.minStock || 0;
                localItems[i]["Ceny"] = ceny;
                pulled++;
            }
            delete remoteMap[code]; 
        } else {
            // Chýba vo Fakturuj.si -> Vytvoriť
            let priceObj = {}, vatObj = {};
            if (localItem["Ceny"]) {
                for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
            }
            const payloadPost = {
                companyIds: [apiConfig.fakturujCompanyId], name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"],
                description: localItem["Popis"] || "", type: "PRODUCT", stock: localItem["Množstvo na sklade"] || 0, minStock: localItem["Minimálna zásoba"] || 0,
                price: priceObj, vatRate: vatObj
            };
            try { 
                await axios.post(`${baseUrl}/warehouse-items`, payloadPost, { headers }); 
                created++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(`Create ${code}: ${e.message}`); }
            await sleep(700);
        }
    }

    // Čo zostalo v remoteMap, chýba lokálne -> Stiahnuť
    for (const rCode in remoteMap) {
        const r = remoteMap[rCode];
        let ceny = {};
        if (r.price) { for (let curr in r.price) { ceny[curr] = { price: r.price[curr], vatRate: (r.vatRate && r.vatRate[curr]) ? r.vatRate[curr] : 0 }; } }
        localItems.push({
            "_id": Date.now().toString() + Math.floor(Math.random()*1000),
            "Kód": r.code || "", "Názov *": r.name || "", "Popis": r.description || "",
            "Merná jednotka": r.unit || "ks", "Množstvo na sklade": r.stock || 0, "Minimálna zásoba": r.minStock || 0, "Ceny": ceny,
            localChanged: false
        });
        pulled++;
    }

    fs.writeFileSync(itemsPath, JSON.stringify(localItems, null, 2));
    let msg = `Synchronizácia hotová.\nOdoslané do Fakturuj.si: ${created + updated}\nStiahnuté z Fakturuj.si: ${pulled}.`;
    if (errors.length > 0) msg += `\nChyby: ${errors.slice(0, 3).join(", ")}`;
    res.json({ success: true, message: msg });

  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 2. STIAHNUŤ Z FAKTURUJ.SI (Prepíše lokálny JSON)
app.post("/api/sync/items/pull", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}` };
    const baseUrl = apiConfig.url.replace(/\/$/, "");
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    const localItems = remoteItems.map(r => {
        let ceny = {};
        if (r.price) { for (let curr in r.price) { ceny[curr] = { price: r.price[curr], vatRate: (r.vatRate && r.vatRate[curr]) ? r.vatRate[curr] : 0 }; } }
        return {
            "_id": Date.now().toString() + Math.floor(Math.random()*10000),
            "Kód": r.code || "", "Názov *": r.name || "", "Popis": r.description || "",
            "Merná jednotka": r.unit || "ks", "Množstvo na sklade": r.stock || 0, "Minimálna zásoba": r.minStock || 0, "Ceny": ceny,
            localChanged: false
        };
    });

    fs.writeFileSync(itemsPath, JSON.stringify(localItems, null, 2));
    res.json({ success: true, message: `Úspešne stiahnutých ${localItems.length} položiek. Lokálna databáza bola prepísaná.` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 3. ODOSLAŤ NA FAKTURUJ.SI (Vytvorí/Aktualizuje všetko z JSONu)
app.post("/api/sync/items/push", async (req, res) => {
  try {
    const { companyId } = req.body;
    const apiConfig = getApiConfig(companyId);
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    let localItems = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
    const remoteItems = await fetchRemoteItems(baseUrl, apiConfig.fakturujCompanyId, headers);

    let remoteMap = {};
    remoteItems.forEach(r => { if (r.code) remoteMap[r.code] = r; });
    let created = 0, updated = 0, errors = [];

    for (let i = 0; i < localItems.length; i++) {
        const localItem = localItems[i];
        const code = String(localItem["Kód"] || "").trim();
        if (!code) continue;

        let priceObj = {}, vatObj = {};
        if (localItem["Ceny"]) {
            for (let curr in localItem["Ceny"]) { priceObj[curr] = localItem["Ceny"][curr].price; vatObj[curr] = localItem["Ceny"][curr].vatRate; }
        }

        const remote = remoteMap[code];
        if (remote) {
            const payloadPatch = { name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", price: priceObj, vatRate: vatObj };
            try { 
                await axios.patch(`${baseUrl}/warehouse-items/${remote._id || remote.id}`, payloadPatch, { headers }); 
                updated++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(e.message); }
        } else {
            const payloadPost = { companyIds: [apiConfig.fakturujCompanyId], name: localItem["Názov *"], code: code, unit: localItem["Merná jednotka"], description: localItem["Popis"] || "", type: "PRODUCT", stock: localItem["Množstvo na sklade"] || 0, minStock: localItem["Minimálna zásoba"] || 0, price: priceObj, vatRate: vatObj };
            try { 
                await axios.post(`${baseUrl}/warehouse-items`, payloadPost, { headers }); 
                created++; 
                localItems[i].localChanged = false;
            } catch (e) { errors.push(e.message); }
        }
        await sleep(700);
    }

    fs.writeFileSync(itemsPath, JSON.stringify(localItems, null, 2));
    let msg = `Odoslané na Fakturuj.si. Vytvorené: ${created}, Aktualizované: ${updated}.`;
    if (errors.length > 0) msg += `\nChyby: ${errors.slice(0, 3).join(", ")}`;
    res.json({ success: true, message: msg });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// --- ODOSLANIE DO FAKTURUJ.SI ---

app.post("/api/push-to-fakturuj/:id", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
    
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    
    if (!apiConfig) return res.status(400).json({ error: "Pre túto firmu nie je nastavené API." });

    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const cSet = settings.perCompany?.[doc.companyId] || {};
    
    if (cSet.testMode !== false) return res.status(400).json({ error: "Ste v testovacom režime. Odoslanie je zablokované." });

    const headers = { "Authorization": `Bearer ${apiConfig.key}`, "Content-Type": "application/json" };
    const baseUrl = apiConfig.url.replace(/\/$/, "");

    const localClients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    const localClient = localClients.find(c => String(c.id) === String(doc.clientId));
    
    if (!localClient) return res.status(400).json({ error: "Klient sa nenašiel v lokálnej databáze." });
    const remoteIdObj = localClient.fakturujIds ? (localClient.fakturujIds[doc.companyId] || localClient.fakturujIds) : null;
    const remoteClientId = remoteIdObj ? remoteIdObj.client : null;
    if (!remoteClientId) return res.status(400).json({ error: "Tento klient nie je zosynchronizovaný s Fakturuj.si pre túto firmu. Najprv prejdite do sekcie 'Klienti / Dodávatelia' a spustite synchronizáciu." });

    let items = doc.items?.item || [];
    if (!Array.isArray(items)) items = [items];
    const apiItems = items.map(item => ({ name: item.description || "Položka", quantity: parseFloat(item.quantity) || 1, unit: item.unit || "ks", price: parseFloat(item.price) || 0, vatRate: parseFloat(item.vat) || 0 }));

    const parseDate = (str) => str ? new Date(str).getTime() : Date.now();
    const payload = {
      companyId: apiConfig.fakturujCompanyId, currency: "EUR", paymentMethod: "BANK_TRANSFER", items: apiItems,
      issueDate: parseDate(doc.issueDate), dueDate: parseDate(doc.validUntil), deliveryDate: parseDate(doc.deliveryDate || doc.issueDate),
      note: doc.note || "", clientId: remoteClientId
    };
    
    if (cSet.noPeppolSend === true) payload.peppolHoldAutoSend = true;

    const dType = doc.docType || (doc.number.includes("PP") ? "PP" : doc.number.includes("ZP") ? "ZP" : "CP");

    let endpoint = "/invoices";
    if (dType === "CP") {
        endpoint = "/quotations";
    } else if (dType === "ZP") {
        endpoint = "/advance-invoices";
        
        // NOVÉ: Výpočet sumToPay pre zálohovú faktúru
        let sumToPay = 0;
        if (doc.summary && doc.summary.grandTotal) {
            let val = doc.summary.grandTotal;
            if (typeof val === "object") val = val["#text"] || 0;
            // Vyčistíme string od "€" a medzier a prevedieme na číslo
            sumToPay = parseFloat(String(val).replace(/[^\d.,-]/g, "").replace(",", ".")) || 0;
        }
        payload.sumToPay = sumToPay;
    }

    const response = await axios.post(`${baseUrl}${endpoint}`, payload, { headers });
    const data = response.data;
    
    let msg = `Dokument bol úspešne odoslaný do Fakturuj.si!\nČíslo dokladu: ${data.number}\nOdkaz: ${data.url}`;

    doc.remoteId = data.id;
    doc.remoteNumber = data.number;
    fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));

        if (req.body.sendToCustomer) {
        try {
            // Zoberieme SMTP z nastavení danej firmy
            const smtpHost = cSet.smtpHost;
            const smtpPort = cSet.smtpPort || 465;
            const smtpUser = cSet.smtpUser;
            const smtpPass = cSet.smtpPass;
            const smtpFrom = cSet.smtpFrom || smtpUser;

            if (!smtpHost || !smtpUser || !smtpPass) {
                throw new Error("SMTP server nie je nakonfigurovaný v Nastaveniach pre túto firmu.");
            }

            let pdfBuffer;
            try {
                // Vygenerujeme PDF z nášho systému pomocou headless prehliadača
                const browser = await puppeteer.launch({ headless: "new" });
                const page = await browser.newPage();
                
                // Prenesieme prihlasovaciu session do Puppeteeru, aby videl dokument
                if (req.headers.cookie) {
                    const cookies = req.headers.cookie.split(';').map(c => {
                        const [name, ...rest] = c.trim().split('=');
                        return { name, value: rest.join('='), domain: 'localhost', path: '/' };
                    });
                    await page.setCookie(...cookies);
                }

                const pdfUrl = `http://localhost:${PORT}/quotation.html?id=${req.params.id}&generate_pdf=true`;
                await page.goto(pdfUrl, { waitUntil: 'networkidle0' });
                
                // NOVÉ: Zapneme tlačový režim a donútime stránku vygenerovať HTML
                await page.emulateMediaType('print');
                await page.evaluate(() => { if (typeof preparePrint === 'function') preparePrint(false); });
                
                // Čakáme na signál z prehliadača, že všetko je pripravené (max 15 sekúnd)
                await page.waitForFunction('window.isPdfReady === true', { timeout: 15000 });
                
                pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
                await browser.close();
            } catch (pdfErr) {
                console.error("Chyba pri generovaní nášho PDF, sťahujem z Fakturuj.si:", pdfErr);
                // Fallback na pôvodné PDF z Fakturuj.si, ak by Puppeteer zlyhal
                const pdfResponse = await axios.get(`${baseUrl}${endpoint}/${data.id}/pdf`, { headers, responseType: 'arraybuffer' });
                pdfBuffer = Buffer.from(pdfResponse.data, 'binary');
            }
            let xmlBuffer = null;
            try {
                const xmlResponse = await axios.get(`${baseUrl}${endpoint}/${data.id}/ubl`, { headers });
                xmlBuffer = Buffer.from(xmlResponse.data, 'utf8');
            } catch(e) { /* UBL nemusí byť dostupné pre všetky typy dokladov */ }

            const transporter = nodemailer.createTransport({
                host: smtpHost, 
                port: parseInt(smtpPort),
                secure: parseInt(smtpPort) === 465, // true pre 465, false pre 587 a iné
                auth: { user: smtpUser, pass: smtpPass }
            });

            const clientEmail = localClient.email;
            if (!clientEmail) throw new Error("Klient nemá vyplnený e-mail.");

            const mailOptions = {
                from: `"${doc.companySnapshot?.name || 'Fakturka'}" <${smtpFrom}>`,
                to: clientEmail, 
                subject: `Dokument ${data.number} - ${doc.companySnapshot?.name}`,
                text: `Dobrý deň,\n\nv prílohe Vám zasielame dokument ${data.number}.\n\nS pozdravom,\n${doc.companySnapshot?.name}`,
                attachments: [{ filename: `${data.number}.pdf`, content: pdfBuffer }]
            };
            if (xmlBuffer) mailOptions.attachments.push({ filename: `${data.number}.xml`, content: xmlBuffer });

            await transporter.sendMail(mailOptions);
            msg += `\n\nDokument bol úspešne odoslaný zákazníkovi na e-mail (${clientEmail}).`;
        } catch (sendErr) { 
            msg += `\n\n(Nepodarilo sa odoslať e-mail: ${sendErr.message})`; 
        }
    }

    res.json({ success: true, message: msg });

  } catch (err) {
    const errMsg = err.response?.data ? JSON.stringify(err.response.data) : err.message;
    res.status(500).json({ error: `Chyba z Fakturuj.si: ${errMsg}` });
  }
});

app.post("/api/send-email/:id", upload.array('attachments'), async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).json({ error: "Dokument sa nenašiel." });
    
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const cSet = settings.perCompany?.[doc.companyId] || {};

    const smtpHost = cSet.smtpHost;
    const smtpPort = cSet.smtpPort || 465;
    const smtpUser = cSet.smtpUser;
    const smtpPass = cSet.smtpPass;
    const smtpFrom = cSet.smtpFrom || smtpUser;

    if (!smtpHost || !smtpUser || !smtpPass) {
        return res.status(400).json({ error: "SMTP server nie je nakonfigurovaný v Nastaveniach." });
    }

    const transporter = nodemailer.createTransport({
        host: smtpHost, port: parseInt(smtpPort), secure: parseInt(smtpPort) === 465,
        auth: { user: smtpUser, pass: smtpPass }
    });

    // 1. Vygenerujeme naše PDF, len ak je zaškrtnuté
    let pdfBuffer;
    if (req.body.includePdf === 'true') {
        try {
            const browser = await puppeteer.launch({ headless: "new" });
            const page = await browser.newPage();
            if (req.headers.cookie) {
                const cookies = req.headers.cookie.split(';').map(c => {
                    const [name, ...rest] = c.trim().split('=');
                    return { name, value: rest.join('='), domain: 'localhost', path: '/' };
                });
                await page.setCookie(...cookies);
            }
            const pdfUrl = `http://localhost:${PORT}/quotation.html?id=${req.params.id}&generate_pdf=true`;
            await page.goto(pdfUrl, { waitUntil: 'networkidle0' });
            await page.emulateMediaType('print');
            await page.evaluate(() => { if (typeof preparePrint === 'function') preparePrint(false); });
            await page.waitForFunction('window.isPdfReady === true', { timeout: 15000 });
            pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
            await browser.close();
        } catch (pdfErr) {
            console.error("Chyba pri generovaní PDF:", pdfErr);
        }
    }

    // 2. Pripravíme prílohy
    const attachments = [];
    if (pdfBuffer) attachments.push({ filename: `${doc.number}.pdf`, content: pdfBuffer });

    // Stiahneme XML, len ak je zaškrtnuté
    if (req.body.includeXml === 'true' && apiConfig && doc.remoteId) {
                let xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/invoices/${doc.remoteId}/peppol/xml`;
        if (doc.number.includes("CP")) xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/quotations/${doc.remoteId}/peppol/xml`;
        else if (doc.number.includes("ZP")) xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/advance-invoices/${doc.remoteId}/peppol/xml`;

        try {
            // Skúsime najprv nové /peppol/xml (pre faktúry), ak zlyhá, skúsime /ubl
            let xmlResponse;
            try {
                xmlResponse = await axios.get(xmlUrl, { headers: { "Authorization": `Bearer ${apiConfig.key}` } });
            } catch (e) {
                const fallbackUrl = xmlUrl.replace("/peppol/xml", "/ubl");
                xmlResponse = await axios.get(fallbackUrl, { headers: { "Authorization": `Bearer ${apiConfig.key}` } });
            }
            attachments.push({ filename: `${doc.number}.xml`, content: Buffer.from(xmlResponse.data, 'utf8') });
        } catch(e) { console.error("XML sa nepodarilo stiahnuť:", e.message); }
    }

    // Pridáme vlastné prílohy od používateľa
    if (req.files) {
        req.files.forEach(f => attachments.push({ filename: f.originalname, content: f.buffer }));
    }

    // 3. Odošleme e-mail
    const mailOptions = {
        from: `"${doc.companySnapshot?.name || 'Fakturka'}" <${smtpFrom}>`,
        to: req.body.to,
        subject: req.body.subject,
        text: req.body.body,
        attachments: attachments
    };

    await transporter.sendMail(mailOptions);
    
    // Zapíšeme do XML, že sme odoslali email
    doc.emailSentAt = new Date().toISOString();
    fs.writeFileSync(filePath, new XMLBuilder({ format: true }).build({ document: doc }));

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.get("/api/documents/:id/ubl", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).send("Dokument sa nenašiel.");
    
    const doc = new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document;
    const apiConfig = getApiConfig(doc.companyId);
    if (!apiConfig) return res.status(400).send("Pre túto firmu nie je nastavené API.");
    if (!doc.remoteId) return res.status(400).send("Dokument ešte nebol odoslaný do Fakturuj.si.");

    let xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/invoices/${doc.remoteId}/peppol/xml`;
    if (doc.number.includes("CP")) xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/quotations/${doc.remoteId}/peppol/xml`;
    else if (doc.number.includes("ZP")) xmlUrl = `${apiConfig.url.replace(/\/$/, "")}/advance-invoices/${doc.remoteId}/peppol/xml`;

    let xmlResponse;
    try {
        xmlResponse = await axios.get(xmlUrl, { headers: { "Authorization": `Bearer ${apiConfig.key}` } });
    } catch (e) {
        // Ak zlyhá /peppol/xml, skúsime fallback /ubl
        const fallbackUrl = xmlUrl.replace("/peppol/xml", "/ubl");
        xmlResponse = await axios.get(fallbackUrl, { headers: { "Authorization": `Bearer ${apiConfig.key}` } });
    }

    res.setHeader("Content-Disposition", `attachment; filename="${doc.number}.xml"`);
    res.setHeader("Content-Type", "application/xml");
    res.send(xmlResponse.data);
  } catch (err) {
    res.status(500).send("Chyba pri sťahovaní XML z Fakturuj.si: " + err.message);
  }
});

app.get("/api/documents/:id/pdf", async (req, res) => {
  try {
    const filePath = getFilePath(req.params.id);
    if (!filePath) return res.status(404).send("Dokument sa nenašiel.");
    
    // Generovanie cez Puppeteer (rovnaké ako pri e-maile)
    const browser = await puppeteer.launch({ headless: "new" });
    const page = await browser.newPage();
    if (req.headers.cookie) {
        const cookies = req.headers.cookie.split(';').map(c => {
            const [name, ...rest] = c.trim().split('=');
            return { name, value: rest.join('='), domain: 'localhost', path: '/' };
        });
        await page.setCookie(...cookies);
    }
    const pdfUrl = `http://localhost:${PORT}/quotation.html?id=${req.params.id}&generate_pdf=true`;
    await page.goto(pdfUrl, { waitUntil: 'networkidle0' });
    await page.emulateMediaType('print');
    await page.evaluate(() => { if (typeof preparePrint === 'function') preparePrint(false); });
    await page.waitForFunction('window.isPdfReady === true', { timeout: 15000 });
    const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
    await browser.close();

    res.setHeader("Content-Disposition", `attachment; filename="dokument_${req.params.id}.pdf"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).send("Chyba pri generovaní PDF: " + err.message);
  }
});

app.listen(PORT, () => console.log(`Server beží na http://localhost:${PORT}`));