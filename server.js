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
  }),
);

app.use(express.static(path.join(__dirname, "public")));

app.post("/api/auth/login", (req, res) => {
  const { password } = req.body;
  if (password === process.env.APP_PASSWORD) {
    req.session.loggedIn = true;
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, message: "Nesprávne heslo" });
  }
});
app.get("/api/auth/status", (req, res) =>
  res.json({ loggedIn: !!req.session.loggedIn }),
);

app.use("/api", (req, res, next) => {
  if (
    req.session.loggedIn ||
    req.path === "/auth/login" ||
    req.path === "/auth/status"
  )
    next();
  else res.status(401).json({ error: "Neautorizovaný prístup" });
});

app.get("/api/items", (req, res) => {
  try {
    const filePath = path.join(__dirname, "sablona-sklad.xlsx");
    if (!fs.existsSync(filePath)) throw new Error("Súbor sa nenašiel!");
    const workbook = xlsx.readFile(filePath);
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];
    res.json(xlsx.utils.sheet_to_json(worksheet));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const dataDir = path.join(__dirname, "data");
const settingsPath = path.join(dataDir, "settings.json");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);

const defaultSettings = {
  defaultCompanyId: "",
  activeCompanyId: "",
  primaryColor: "#0056b3",
  testMode: true,
  customText: "Toto je textový blok...",
  cpValidityDays: 15,
  faDueDays: 15,
  dateFormat: "DD.MM.YYYY",
  repairPassword: "admin123",
};
if (!fs.existsSync(settingsPath))
  fs.writeFileSync(settingsPath, JSON.stringify(defaultSettings, null, 2));

app.get("/api/settings", (req, res) =>
  res.json(JSON.parse(fs.readFileSync(settingsPath, "utf8"))),
);
app.post("/api/settings", (req, res) => {
  fs.writeFileSync(settingsPath, JSON.stringify(req.body, null, 2));
  res.json({ success: true });
});

const clientsPath = path.join(dataDir, "clients.json");
const companiesPath = path.join(dataDir, "companies.json");
if (!fs.existsSync(clientsPath)) fs.writeFileSync(clientsPath, "[]");
if (!fs.existsSync(companiesPath)) fs.writeFileSync(companiesPath, "[]");

app.get("/api/clients", (req, res) =>
  res.json(JSON.parse(fs.readFileSync(clientsPath, "utf8"))),
);
app.post("/api/clients", (req, res) => {
  const clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
  const newClient = req.body;
  newClient.id = Date.now().toString();
  clients.push(newClient);
  fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
  res.json({ success: true, client: newClient });
});
app.put("/api/clients/:id", (req, res) => {
  try {
    let clients = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    const index = clients.findIndex(
      (c) => String(c.id) === String(req.params.id),
    );
    if (index === -1) return res.status(404).json({ error: "Nenájdené" });
    clients[index] = { ...clients[index], ...req.body };
    fs.writeFileSync(clientsPath, JSON.stringify(clients, null, 2));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/companies", (req, res) =>
  res.json(JSON.parse(fs.readFileSync(companiesPath, "utf8"))),
);
app.post("/api/companies", (req, res) => {
  const companies = JSON.parse(fs.readFileSync(companiesPath, "utf8"));
  const newCompany = req.body;
  newCompany.id = Date.now().toString();
  companies.push(newCompany);
  fs.writeFileSync(companiesPath, JSON.stringify(companies, null, 2));
  res.json({ success: true, company: newCompany });
});
app.put("/api/companies/:id", (req, res) => {
  try {
    let companies = JSON.parse(fs.readFileSync(companiesPath, "utf8"));
    const index = companies.findIndex(
      (c) => String(c.id) === String(req.params.id),
    );
    if (index === -1) return res.status(404).json({ error: "Nenájdené" });
    companies[index] = { ...companies[index], ...req.body };
    fs.writeFileSync(companiesPath, JSON.stringify(companies, null, 2));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// NOVÁ POMOCNÁ FUNKCIA: Nájde súbor podľa ID dokumentu (podporuje starý aj nový formát názvu)
const getFilePath = (id) => {
  const docsDir = path.join(dataDir, "documents");
  if (!fs.existsSync(docsDir)) return null;
  const files = fs.readdirSync(docsDir);
  // Skúsime nájsť presný názov (pre staré súbory)
  let file = files.find((f) => f === `${id}.xml`);
  if (!file) {
    // Ak nenájdeme, hľadáme podľa nového formátu companyId_id.xml
    file = files.find((f) => f.endsWith(`_${id}.xml`));
  }
  return file ? path.join(docsDir, file) : null;
};

app.post("/api/save-document", (req, res) => {
  try {
    const { type, data } = req.body;
    const docsDir = path.join(dataDir, "documents");
    if (!fs.existsSync(docsDir)) fs.mkdirSync(docsDir);

    if (data.documentNumber) {
      const documentNumber = data.documentNumber;
      const filePath = getFilePath(documentNumber); // Použitie novej funkcie

      if (!filePath)
        return res.status(404).json({ error: "Dokument sa nenašiel." });

      const parser = new XMLParser();
      const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));

      if (
        jsonObj.document.isLocked === true ||
        jsonObj.document.isLocked === "true"
      ) {
        return res.status(403).json({ error: "Dokument je zamknutý." });
      }

      const xmlObj = {
        document: {
          ...jsonObj.document,
          ...data,
          date: new Date().toISOString(),
          isLocked: jsonObj.document.isLocked,
        },
      };
      delete xmlObj.document.documentNumber;
      const builder = new XMLBuilder({ format: true });
      fs.writeFileSync(filePath, builder.build(xmlObj));
      return res.json({
        success: true,
        documentNumber: documentNumber,
        updated: true,
      });
    }

    const year = new Date().getFullYear().toString().slice(-2);
    const companyId = data.companyId;

    let safeType = type;
    if (type === "FA" || type === "VF") safeType = "PP";

    const files = fs.readdirSync(docsDir);
    let maxNum = 0;
    const prefix = `${year}${safeType}`;

    files.forEach((file) => {
      if (file.endsWith(".xml")) {
        try {
          const filePath = path.join(docsDir, file);
          const parser = new XMLParser();
          const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));

          if (
            jsonObj.document &&
            String(jsonObj.document.companyId) === String(companyId) &&
            file.includes(prefix) // OPRAVA: file.includes namiesto file.startsWith, pretože súbor má prefix ID firmy
          ) {
            // OPRAVA: Získanie čísla z XML obsahu, nie z názvu súboru
            const numMatch = jsonObj.document.number.match(
              new RegExp(`${prefix}(\\d+)$`),
            );
            if (numMatch) {
              const num = parseInt(numMatch[1]);
              if (num > maxNum) maxNum = num;
            }
          }
        } catch (e) {}
      }
    });

    const seqNum = (maxNum + 1).toString().padStart(3, "0");
    const documentNumber = `${prefix}${seqNum}`;

    let docTypeName = "Cenová ponuka";
    if (safeType === "ZP") docTypeName = "Zálohová faktúra";
    if (safeType === "PP") docTypeName = "Faktúra";
    if (safeType === "OP") docTypeName = "Opravná faktúra"; // Ak by si neskôr pridal opravné

    const xmlObj = {
      document: {
        number: documentNumber,
        type: docTypeName,
        date: new Date().toISOString(),
        isLocked: false,
        ...data,
      },
    };

    const builder = new XMLBuilder({ format: true });

    // OPRAVA: Názov súboru bude obsahovať ID firmy, aby sa zabránilo prepisovaniu
    const fileName = `${companyId}_${documentNumber}.xml`;
    fs.writeFileSync(path.join(docsDir, fileName), builder.build(xmlObj));

    res.json({ success: true, documentNumber: documentNumber, updated: false });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Nepodarilo sa uložiť dokument." });
  }
});

app.post("/api/repair-numbering", (req, res) => {
  try {
    const { password } = req.body;
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    if (password !== settings.repairPassword)
      return res.status(401).json({ error: "Nesprávne heslo." });

    const docsDir = path.join(dataDir, "documents");
    if (!fs.existsSync(docsDir))
      return res.json({
        success: true,
        message: "Priečinok s dokumentmi je prázdny.",
      });

    const files = fs.readdirSync(docsDir).filter((f) => f.endsWith(".xml"));
    const parser = new XMLParser();

    let stats = {};
    let missingCompanyIds = [];

    files.forEach((file) => {
      try {
        const jsonObj = parser.parse(
          fs.readFileSync(path.join(docsDir, file), "utf8"),
        );
        const doc = jsonObj.document;
        if (!doc) return;

        const cid = doc.companyId ? String(doc.companyId) : "NEZNAMA_FIRMA";
        if (cid === "NEZNAMA_FIRMA") {
          if (!missingCompanyIds.includes(doc.number))
            missingCompanyIds.push(doc.number);
          return;
        }

        const numMatch = doc.number.match(/(\d{3})$/);
        if (numMatch) {
          const typeKey = doc.number.replace(/\d{3}$/, "");
          const key = `${cid}-${typeKey}`;
          const num = parseInt(numMatch[1]);
          if (!stats[key]) stats[key] = [];
          stats[key].push(num);
        }
      } catch (e) {}
    });

    let messages = [];

    for (const key in stats) {
      const nums = stats[key].sort((a, b) => a - b);
      let missing = [];
      for (let i = 1; i < nums.length; i++) {
        if (nums[i] - nums[i - 1] > 1) {
          for (let m = nums[i - 1] + 1; m < nums[i]; m++) {
            missing.push(m.toString().padStart(3, "0"));
          }
        }
      }
      if (missing.length > 0) {
        messages.push(
          `Chýbajúce čísla pre ${key.split("-")[1]}: ${missing.join(", ")}`,
        );
      }
    }

    if (missingCompanyIds.length > 0) {
      messages.push(
        `Dokumenty bez priradenej firmy (treba ich manuálne opraviť v XML): ${missingCompanyIds.join(", ")}`,
      );
    }

    if (messages.length === 0) {
      res.json({
        success: true,
        message:
          "Systém číslovania bol overený. Všetky čísla na seba nadväzujú a sú v poriadku.",
      });
    } else {
      res.json({
        success: true,
        message: "Nájdené nezrovnalosti:\n\n" + messages.join("\n"),
      });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/documents", (req, res) => {
  try {
    const docsDir = path.join(dataDir, "documents");
    if (!fs.existsSync(docsDir)) return res.json([]);
    const files = fs.readdirSync(docsDir).filter((f) => f.endsWith(".xml"));
    const parser = new XMLParser();
    let documents = [];

    files.forEach((file) => {
      const jsonObj = parser.parse(
        fs.readFileSync(path.join(docsDir, file), "utf8"),
      );
      if (jsonObj.document) {
        const doc = jsonObj.document;
        documents.push({
          number: doc.number,
          type: doc.type,
          date: doc.issueDate || doc.date,
          grandTotal: doc.summary?.grandTotal || "0.00 €",
          clientId: doc.clientId,
          companyId: doc.companyId,
          isLocked: doc.isLocked === true || doc.isLocked === "true",
          isPaid: doc.isPaid === true || doc.isPaid === "true",
          parentDocument: doc.parentDocument || null,
        });
      }
    });
    documents.sort((a, b) => b.number.localeCompare(a.number));
    res.json(documents);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/documents/:id", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id); // Použitie novej funkcie
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });
    res.json(new XMLParser().parse(fs.readFileSync(filePath, "utf8")).document);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/documents/:id/lock", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id); // Použitie novej funkcie
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });

    const parser = new XMLParser();
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    jsonObj.document.isLocked = req.body.lock;
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/documents/:id/paid", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id); // Použitie novej funkcie
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });

    const parser = new XMLParser();
    const builder = new XMLBuilder({ format: true });
    const jsonObj = parser.parse(fs.readFileSync(filePath, "utf8"));
    jsonObj.document.isPaid = req.body.paid;
    fs.writeFileSync(filePath, builder.build(jsonObj));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete("/api/documents/:id", (req, res) => {
  try {
    const filePath = getFilePath(req.params.id); // Použitie novej funkcie
    if (!filePath) return res.status(404).json({ error: "Nenájdené" });

    const jsonObj = new XMLParser().parse(fs.readFileSync(filePath, "utf8"));
    if (
      jsonObj.document.isLocked === true ||
      jsonObj.document.isLocked === "true"
    ) {
      return res.status(403).json({ error: "Dokument je zamknutý." });
    }
    fs.unlinkSync(filePath);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`Server beží na http://localhost:${PORT}`));
