const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { getPool } = require("./db");
const { detectFileType } = require("./expenseArchive");

const MIGRATION_PATH = path.join(__dirname, "migrations", "010_help_articles.sql");
const IMAGE_MIGRATION_PATH = path.join(__dirname, "migrations", "011_help_article_images.sql");
const GALLERY_MIGRATION_PATH = path.join(__dirname, "migrations", "012_help_gallery.sql");
const MAX_HELP_IMAGE_BYTES = 5 * 1024 * 1024;
const HELP_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const DEFAULT_HELP_ARTICLES = [
  {
    id: "builtin-start",
    slug: "start",
    title: "Začíname",
    body: "Najprv nastavte firmy a ich prístupy, potom doplňte klientov a dodávateľov. Nastavenia ako fakturačné údaje, e-mail a Fakturuj.si API sa vedú podľa firmy. Používateľ vidí iba firmy, ktoré mu boli pridelené.",
    linkLabel: "Správa firiem",
    linkUrl: "/companies.html",
  },
  {
    id: "builtin-documents",
    slug: "documents",
    title: "Doklady a pracovný postup",
    body: "Dashboard je hlavný prehľad dokladov: cenové ponuky (CP), zálohové faktúry (ZP), vyúčtovacie faktúry (PP), dobropisy (DP), daňové doklady k platbám (DDP) a prijaté faktúry. Otvorte príslušnú záložku, vyberte firmu a doklad.\n\nTypický postup pri obchodnom doklade:\n1. Vytvorte cenovú ponuku (CP).\n2. Podľa dohody vytvorte zálohovú faktúru (ZP).\n3. Po dodaní a vyúčtovaní vytvorte vyúčtovaciu faktúru (PP).\n4. Úhradu evidujte pri príslušnom doklade; dobropisy (DP) použite pri oprave dokladu.\n\nPri nadväzných dokladoch skontrolujte väzby a sumy. Synchronizácia s Fakturuj.si a odoslanie zákazníkovi sú samostatné kroky.",
    linkLabel: "Otvoriť dashboard",
    linkUrl: "/dashboard.html",
  },
  {
    id: "builtin-expenses",
    slug: "expenses",
    title: "Prijaté faktúry a náklady",
    body: "Náklady sa načítavajú z Fakturuj.si pre firmy s nastaveným API. Prijaté doklady z Peppol alebo e-mailu si môžete prezerať, archivovať a doplniť o internú poznámku. Peppol faktúry sú nemenné; interná poznámka zostáva upraviteľná. Manuálne zadanú faktúru možno uložiť lokálne alebo odoslať do Fakturuj.si. Po označení manuálnej faktúry ako zaplatenej sa jej údaje uzamknú.",
    linkLabel: "Otvoriť prijaté faktúry",
    linkUrl: "/dashboard.html?tab=expenses",
  },
  {
    id: "builtin-contacts",
    slug: "contacts",
    title: "Klienti a dodávatelia",
    body: "Kontakty sa používajú pri dokladoch aj pri ručnom zadávaní prijatej faktúry. Pri slovenskom IČO možno vyhľadať dostupné údaje z registra; výsledky si pred uložením skontrolujte. Priradenie kontaktu k firmám určuje, kde ho používatelia môžu používať.",
    linkLabel: "Otvoriť kontakty",
    linkUrl: "/clients.html",
  },
  {
    id: "builtin-settings",
    slug: "settings",
    title: "Nastavenia a prístup",
    body: "V nastaveniach sa spravujú firemné fakturačné údaje, číslovanie, e-mailové účty a prepojenia. API kľúč Fakturuj.si je viazaný na firmu. Používatelia a ich priradené firmy sa nastavujú administrátorsky; pred synchronizáciou skontrolujte, že ste vybrali správnu firmu.",
    linkLabel: "Otvoriť nastavenia",
    linkUrl: "/settings.html",
  },
  {
    id: "builtin-catalog",
    slug: "catalog",
    title: "Sklad a cenník",
    body: "Sklad a cenník slúžia na správu položiek, ktoré môžete opakovane používať pri dokladoch. Skontrolujte názov, cenu a menu položky pred jej vložením do dokladu.",
    linkLabel: "Otvoriť sklad a cenník",
    linkUrl: "/sklad.html",
  },
  {
    id: "builtin-backups",
    slug: "backups",
    title: "Zálohovanie a obnova",
    body: "Úplná záloha zahŕňa databázu a uložené súbory vrátane textov Pomoci. Obnovu vykonávajte iba z overenej zálohy. Firemná záloha je určená na obnovu údajov vybranej firmy; spoločné texty Pomoci obnovuje úplná záloha.",
    linkLabel: "Záloha / Obnovenie",
    linkUrl: "/backup.html",
  },
  {
    id: "builtin-community",
    slug: "community",
    title: "Používateľské doplnenia",
    body: "Každý prihlásený používateľ môže pridať, upraviť alebo vymazať vlastné vysvetlenie či pracovný postup. Doplnenia sú spoločné a viditeľné pre všetkých používateľov. Do Pomoci nevkladajte heslá, API kľúče ani iné tajné alebo osobné údaje.",
    linkLabel: "",
    linkUrl: "",
  },
  {
    id: "builtin-gallery",
    slug: "gallery",
    title: "Galéria obrázkov",
    body: "Galéria obrázkov je spoločná pre prihlásených používateľov. Vytvárajte kategórie, nahrávajte obrázky alebo pridávajte priame HTTPS odkazy na obrázky. Nahrané obrázky sú uložené v databáze a patria do úplnej zálohy; firemná záloha ich neobsahuje. Externý obrázok sa načíta priamo v prehliadači, preto použite dôveryhodný zdroj; jeho dostupnosť a obsah spravuje vzdialený server. V editore článku vyberte obrázok z galérie a vložte ho na miesto kurzora. Obrázok použitý v článku nemožno z galérie odstrániť, kým ho z článku neodstránite.",
    linkLabel: "",
    linkUrl: "",
  },
];

function inputText(value, label, maxLength, { required = false } = {}) {
  if (typeof value !== "string") {
    if (required) throw Object.assign(new Error(`Vyplňte pole ${label}.`), { status: 400 });
    return "";
  }
  const text = value.trim();
  if (required && !text) throw Object.assign(new Error(`Vyplňte pole ${label}.`), { status: 400 });
  if (text.length > maxLength) {
    throw Object.assign(new Error(`Pole ${label} môže mať najviac ${maxLength} znakov.`), { status: 400 });
  }
  return text;
}

function splitSqlStatements(sql) {
  const statements = [];
  let statement = "";
  let quote = "";
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (inLineComment) {
      if (character === "\n") {
        statement += "\n";
        inLineComment = false;
      }
      continue;
    }
    if (inBlockComment) {
      if (character === "*" && next === "/") {
        index += 1;
        inBlockComment = false;
        statement += " ";
      }
      continue;
    }
    if (quote) {
      statement += character;
      if (character === "\\" && quote !== "`" && next !== undefined) {
        statement += next;
        index += 1;
      } else if (character === quote) {
        if (next === quote) {
          statement += next;
          index += 1;
        } else {
          quote = "";
        }
      }
      continue;
    }

    if (character === "'" || character === "\"" || character === "`") {
      quote = character;
      statement += character;
    } else if (character === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
    } else if (character === "-" && next === "-") {
      inLineComment = true;
      index += 1;
    } else if (character === "#") {
      inLineComment = true;
    } else if (character === ";") {
      const trimmed = statement.trim();
      if (trimmed) statements.push(trimmed);
      statement = "";
    } else {
      statement += character;
    }
  }

  const trimmed = statement.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

function normalizeHelpUrl(value) {
  const linkUrl = inputText(value, "Odkaz", 2048);
  if (!linkUrl) return "";
  if (linkUrl.startsWith("/") && !linkUrl.startsWith("//") && !linkUrl.includes("\\")) {
    return linkUrl;
  }
  let url;
  try {
    url = new URL(linkUrl);
  } catch {
    throw Object.assign(new Error("Odkaz musí byť interná cesta alebo platná HTTP/HTTPS adresa."), { status: 400 });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw Object.assign(new Error("Odkaz môže používať iba HTTP alebo HTTPS."), { status: 400 });
  }
  if (url.username || url.password) {
    throw Object.assign(new Error("Odkaz nesmie obsahovať prihlasovacie údaje."), { status: 400 });
  }
  return url.href;
}

function normalizeHelpArticleInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw Object.assign(new Error("Údaje článku nemajú platný formát."), { status: 400 });
  }
  const title = inputText(input.title, "Nadpis", 180, { required: true });
  const body = inputText(input.body, "Text", 12000, { required: true });
  const linkUrl = normalizeHelpUrl(input.linkUrl);
  const linkLabel = inputText(input.linkLabel, "Text odkazu", 120);
  if (linkLabel && !linkUrl) {
    throw Object.assign(new Error("Text odkazu vyžaduje aj adresu odkazu."), { status: 400 });
  }
  return {
    title,
    body,
    linkLabel: linkUrl ? linkLabel || "Otvoriť odkaz" : "",
    linkUrl,
  };
}

function normalizeExternalImageUrl(value) {
  const imageUrl = inputText(value, "URL obrázka", 2048, { required: true });
  let url;
  try {
    url = new URL(imageUrl);
  } catch {
    throw Object.assign(new Error("Zadajte úplnú HTTPS adresu obrázka."), { status: 400 });
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw Object.assign(new Error("Externý obrázok musí používať HTTPS a nesmie obsahovať prihlasovacie údaje."), { status: 400 });
  }
  if (url.href.length > 2048) {
    throw Object.assign(new Error("Adresa obrázka môže mať najviac 2048 znakov."), { status: 400 });
  }
  return url.href;
}

function decodeHelpHtmlAttribute(value) {
  return value.replace(/&(?:amp|quot|lt|gt|#39);/g, (entity) => ({
    "&amp;": "&",
    "&quot;": "\"",
    "&lt;": "<",
    "&gt;": ">",
    "&#39;": "'",
  })[entity]);
}

function extractHelpImageSources(body) {
  const sources = [];
  for (const tag of body.matchAll(/<img\b[^>]*\/?>/gi)) {
    const attributes = tag[0].match(/^<img\s+src="([^"]+)"\s+alt="([^"]*)"\s*\/?>$/i);
    if (!attributes) {
      throw Object.assign(new Error("Obrázok musí byť vložený cez galériu Pomoci."), { status: 400 });
    }
    sources.push(decodeHelpHtmlAttribute(attributes[1]));
  }
  return sources;
}

async function validateHelpImageReferences(connection, body, articleId, hasLegacyImage) {
  const legacySource = `/api/help/articles/${encodeURIComponent(articleId)}/image`;
  for (const source of extractHelpImageSources(body)) {
    if (source === legacySource && hasLegacyImage) continue;

    const galleryMatch = source.match(/^\/api\/help\/gallery\/images\/([0-9a-f-]{36})\/content$/i);
    let rows;
    if (galleryMatch) {
      [rows] = await connection.execute(
        "SELECT id FROM help_gallery_images WHERE id = ?",
        [galleryMatch[1]],
      );
    } else {
      let externalUrl;
      try {
        externalUrl = normalizeExternalImageUrl(source);
      } catch {
        throw Object.assign(new Error("Obrázok musí byť vybraný z galérie alebo z bezpečnej HTTPS adresy."), { status: 400 });
      }
      if (externalUrl !== source) {
        throw Object.assign(new Error("Adresa obrázka nie je v kanonickom tvare. Vložte ju znova z galérie."), { status: 400 });
      }
      [rows] = await connection.execute(
        "SELECT id FROM help_gallery_images WHERE image_url = ?",
        [source],
      );
    }
    if (!rows[0]) {
      throw Object.assign(new Error("Vybraný obrázok sa v galérii nenašiel."), { status: 400 });
    }
  }
}

function normalizeHelpImage(image) {
  if (!image) return null;
  if (!Buffer.isBuffer(image.buffer) || image.buffer.length === 0) {
    throw Object.assign(new Error("Vybraný obrázok je prázdny alebo nemá platný formát."), { status: 400 });
  }
  if (image.buffer.length > MAX_HELP_IMAGE_BYTES) {
    throw Object.assign(new Error("Obrázok môže mať najviac 5 MB."), { status: 413 });
  }
  let detected;
  try {
    detected = detectFileType(image.buffer);
  } catch {
    throw Object.assign(new Error("Podporované formáty fotografií sú JPEG, PNG a WebP."), { status: 400 });
  }
  if (!HELP_IMAGE_TYPES.has(detected.mimeType)) {
    throw Object.assign(new Error("Podporované formáty fotografií sú JPEG, PNG a WebP."), { status: 400 });
  }
  return { buffer: image.buffer, mimeType: detected.mimeType };
}

function toIsoString(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function mapHelpArticle(row) {
  return {
    id: String(row.id),
    title: String(row.title || ""),
    body: String(row.body || ""),
    linkLabel: String(row.link_label || ""),
    linkUrl: String(row.link_url || ""),
    isBuiltin: Boolean(Number(row.is_builtin)),
    hasImage: Boolean(row.image_mime_type),
    createdBy: String(row.created_by || ""),
    updatedBy: String(row.updated_by || ""),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

async function ensureSchema() {
  const connection = await getPool().getConnection();
  try {
    const statements = splitSqlStatements(fs.readFileSync(MIGRATION_PATH, "utf8"));
    for (const statement of statements) await connection.query(statement);

    const imageStatements = splitSqlStatements(fs.readFileSync(IMAGE_MIGRATION_PATH, "utf8"));
    const [imageColumns] = await connection.query("SHOW COLUMNS FROM help_articles");
    const existingColumns = new Set(imageColumns.map((column) => String(column.Field)));
    for (const statement of imageStatements) {
      const columnName = statement.match(/ADD COLUMN\s+([a-z_]+)/i)?.[1];
      if (columnName && existingColumns.has(columnName)) continue;
      await connection.query(statement);
      if (columnName) existingColumns.add(columnName);
    }

    const galleryStatements = splitSqlStatements(fs.readFileSync(GALLERY_MIGRATION_PATH, "utf8"));
    for (const statement of galleryStatements) await connection.query(statement);

    for (const article of DEFAULT_HELP_ARTICLES) {
      await connection.execute(
        `INSERT IGNORE INTO help_articles (
           id, builtin_slug, title, body, link_label, link_url, is_builtin
         ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [
          article.id,
          article.slug,
          article.title,
          article.body,
          article.linkLabel,
          article.linkUrl,
        ],
      );
    }
  } finally {
    connection.release();
  }
}

async function listArticles() {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      `SELECT id, title, body, link_label, link_url, is_builtin, image_mime_type,
              created_by, updated_by, created_at, updated_at
       FROM help_articles
       ORDER BY is_builtin DESC, builtin_slug ASC, updated_at DESC, title ASC`,
    );
    return rows.map(mapHelpArticle);
  } finally {
    connection.release();
  }
}

async function createArticle(input, author, image = null) {
  const article = normalizeHelpArticleInput(input);
  const picture = normalizeHelpImage(image);
  const requestedId = inputText(input.id, "ID článku", 64);
  if (requestedId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedId)) {
    throw Object.assign(new Error("ID nového článku nemá platný formát."), { status: 400 });
  }
  const id = requestedId || crypto.randomUUID();
  const createdBy = inputText(author, "Používateľ", 255);
  const connection = await getPool().getConnection();
  try {
    await validateHelpImageReferences(connection, article.body, id, Boolean(picture));
    await connection.execute(
      `INSERT INTO help_articles (
         id, title, body, link_label, link_url, image_data, image_mime_type,
         created_by, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        article.title,
        article.body,
        article.linkLabel,
        article.linkUrl,
        picture?.buffer || null,
        picture?.mimeType || null,
        createdBy,
        createdBy,
      ],
    );
    const [rows] = await connection.execute(
      `SELECT id, title, body, link_label, link_url, is_builtin, image_mime_type,
              created_by, updated_by, created_at, updated_at
       FROM help_articles WHERE id = ?`,
      [id],
    );
    if (!rows[0]) throw new Error("Nový článok Pomoci sa nepodarilo načítať.");
    return mapHelpArticle(rows[0]);
  } finally {
    connection.release();
  }
}

async function updateArticle(id, input, author, { image = null, removeImage = false } = {}) {
  const article = normalizeHelpArticleInput(input);
  const picture = normalizeHelpImage(image);
  const updatedBy = inputText(author, "Používateľ", 255);
  const connection = await getPool().getConnection();
  try {
    const [existingRows] = await connection.execute(
      "SELECT image_mime_type FROM help_articles WHERE id = ?",
      [id],
    );
    if (!existingRows[0]) return null;
    const hasImage = picture
      ? true
      : removeImage ? false : Boolean(existingRows[0].image_mime_type);
    await validateHelpImageReferences(connection, article.body, id, hasImage);
    const imageUpdate = picture
      ? ", image_data = ?, image_mime_type = ?"
      : removeImage ? ", image_data = NULL, image_mime_type = NULL" : "";
    const imageValues = picture ? [picture.buffer, picture.mimeType] : [];
    await connection.execute(
      `UPDATE help_articles
       SET title = ?, body = ?, link_label = ?, link_url = ?, updated_by = ?${imageUpdate}
       WHERE id = ?`,
      [article.title, article.body, article.linkLabel, article.linkUrl, updatedBy, ...imageValues, id],
    );
    const [rows] = await connection.execute(
      `SELECT id, title, body, link_label, link_url, is_builtin, image_mime_type,
              created_by, updated_by, created_at, updated_at
       FROM help_articles WHERE id = ?`,
      [id],
    );
    return rows[0] ? mapHelpArticle(rows[0]) : null;
  } finally {
    connection.release();
  }
}

async function getArticleImage(id) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT image_data, image_mime_type FROM help_articles WHERE id = ?",
      [id],
    );
    if (!rows[0]?.image_data || !rows[0]?.image_mime_type) return null;
    return {
      buffer: Buffer.isBuffer(rows[0].image_data)
        ? rows[0].image_data
        : Buffer.from(rows[0].image_data),
      mimeType: String(rows[0].image_mime_type),
    };
  } finally {
    connection.release();
  }
}

async function deleteArticle(id) {
  const connection = await getPool().getConnection();
  try {
    const [result] = await connection.execute(
      "DELETE FROM help_articles WHERE id = ? AND is_builtin = 0",
      [id],
    );
    return result.affectedRows > 0;
  } finally {
    connection.release();
  }
}

function mapGalleryCategory(row) {
  return {
    id: String(row.id),
    name: String(row.name || ""),
    createdBy: String(row.created_by || ""),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapGalleryImage(row) {
  const id = String(row.id);
  const imageUrl = String(row.image_url || "");
  return {
    id,
    title: String(row.title || ""),
    altText: String(row.alt_text || ""),
    categoryId: row.category_id ? String(row.category_id) : "",
    source: imageUrl || `/api/help/gallery/images/${encodeURIComponent(id)}/content`,
    isExternal: Boolean(imageUrl),
    createdBy: String(row.created_by || ""),
    createdAt: toIsoString(row.created_at),
  };
}

async function validateGalleryCategory(connection, categoryId) {
  if (categoryId == null || categoryId === "") return null;
  if (typeof categoryId !== "string") {
    throw Object.assign(new Error("Kategória galérie nemá platný formát."), { status: 400 });
  }
  const id = inputText(categoryId, "Kategória", 64);
  const [rows] = await connection.execute(
    "SELECT id FROM help_gallery_categories WHERE id = ?",
    [id],
  );
  if (!rows[0]) {
    throw Object.assign(new Error("Vybraná kategória galérie sa nenašla."), { status: 400 });
  }
  return id;
}

async function listGallery() {
  const connection = await getPool().getConnection();
  try {
    const [categoryRows] = await connection.execute(
      `SELECT id, name, created_by, created_at, updated_at
       FROM help_gallery_categories ORDER BY name ASC`,
    );
    const [imageRows] = await connection.execute(
      `SELECT id, category_id, title, alt_text, image_url, created_by, created_at
       FROM help_gallery_images ORDER BY created_at DESC, title ASC`,
    );
    return {
      categories: categoryRows.map(mapGalleryCategory),
      images: imageRows.map(mapGalleryImage),
    };
  } finally {
    connection.release();
  }
}

async function createGalleryCategory(name, author) {
  const normalizedName = inputText(name, "Názov kategórie", 120, { required: true });
  const createdBy = inputText(author, "Používateľ", 255);
  const id = crypto.randomUUID();
  const connection = await getPool().getConnection();
  try {
    await connection.execute(
      "INSERT INTO help_gallery_categories (id, name, created_by) VALUES (?, ?, ?)",
      [id, normalizedName, createdBy],
    );
    const [rows] = await connection.execute(
      "SELECT id, name, created_by, created_at, updated_at FROM help_gallery_categories WHERE id = ?",
      [id],
    );
    return mapGalleryCategory(rows[0]);
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      throw Object.assign(new Error("Kategória s týmto názvom už existuje."), { status: 409 });
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function updateGalleryCategory(id, name) {
  const normalizedName = inputText(name, "Názov kategórie", 120, { required: true });
  const connection = await getPool().getConnection();
  try {
    const [existingRows] = await connection.execute(
      "SELECT id FROM help_gallery_categories WHERE id = ?",
      [id],
    );
    if (!existingRows[0]) return null;
    await connection.execute(
      "UPDATE help_gallery_categories SET name = ? WHERE id = ?",
      [normalizedName, id],
    );
    const [rows] = await connection.execute(
      "SELECT id, name, created_by, created_at, updated_at FROM help_gallery_categories WHERE id = ?",
      [id],
    );
    return rows[0] ? mapGalleryCategory(rows[0]) : null;
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      throw Object.assign(new Error("Kategória s týmto názvom už existuje."), { status: 409 });
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteGalleryCategory(id) {
  const connection = await getPool().getConnection();
  try {
    const [result] = await connection.execute(
      "DELETE FROM help_gallery_categories WHERE id = ?",
      [id],
    );
    return result.affectedRows > 0;
  } finally {
    connection.release();
  }
}

async function createGalleryUpload(input, author, image) {
  const picture = normalizeHelpImage(image);
  if (!picture) {
    throw Object.assign(new Error("Vyberte fotografiu na nahratie."), { status: 400 });
  }
  const originalName = path.basename(String(image.originalname || "")).replace(/\.[^.]+$/, "");
  const title = inputText(input.title || originalName || "Fotografia", "Názov obrázka", 255, { required: true });
  const altText = inputText(input.altText, "Alternatívny text", 500);
  const createdBy = inputText(author, "Používateľ", 255);
  const id = crypto.randomUUID();
  const connection = await getPool().getConnection();
  try {
    const categoryId = await validateGalleryCategory(connection, input.categoryId);
    await connection.execute(
      `INSERT INTO help_gallery_images (
         id, category_id, title, alt_text, image_data, image_mime_type, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, categoryId, title, altText, picture.buffer, picture.mimeType, createdBy],
    );
    const [rows] = await connection.execute(
      `SELECT id, category_id, title, alt_text, image_url, created_by, created_at
       FROM help_gallery_images WHERE id = ?`,
      [id],
    );
    return mapGalleryImage(rows[0]);
  } finally {
    connection.release();
  }
}

async function createGalleryLink(input, author) {
  const imageUrl = normalizeExternalImageUrl(input.url);
  const title = inputText(input.title, "Názov obrázka", 255, { required: true });
  const altText = inputText(input.altText, "Alternatívny text", 500);
  const createdBy = inputText(author, "Používateľ", 255);
  const id = crypto.randomUUID();
  const connection = await getPool().getConnection();
  try {
    const categoryId = await validateGalleryCategory(connection, input.categoryId);
    await connection.execute(
      `INSERT INTO help_gallery_images (
         id, category_id, title, alt_text, image_url, created_by
       ) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, categoryId, title, altText, imageUrl, createdBy],
    );
    const [rows] = await connection.execute(
      `SELECT id, category_id, title, alt_text, image_url, created_by, created_at
       FROM help_gallery_images WHERE id = ?`,
      [id],
    );
    return mapGalleryImage(rows[0]);
  } finally {
    connection.release();
  }
}

async function updateGalleryImageCategory(id, categoryId) {
  const connection = await getPool().getConnection();
  try {
    const normalizedCategoryId = await validateGalleryCategory(connection, categoryId);
    const [existingRows] = await connection.execute(
      "SELECT id FROM help_gallery_images WHERE id = ?",
      [id],
    );
    if (!existingRows[0]) return false;
    await connection.execute(
      "UPDATE help_gallery_images SET category_id = ? WHERE id = ?",
      [normalizedCategoryId, id],
    );
    return true;
  } finally {
    connection.release();
  }
}

async function getGalleryImageContent(id) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.execute(
      "SELECT image_data, image_mime_type FROM help_gallery_images WHERE id = ? AND image_data IS NOT NULL",
      [id],
    );
    if (!rows[0]?.image_data || !rows[0]?.image_mime_type) return null;
    return {
      buffer: Buffer.isBuffer(rows[0].image_data)
        ? rows[0].image_data
        : Buffer.from(rows[0].image_data),
      mimeType: String(rows[0].image_mime_type),
    };
  } finally {
    connection.release();
  }
}

async function deleteGalleryImage(id) {
  const connection = await getPool().getConnection();
  try {
    const [imageRows] = await connection.execute(
      "SELECT image_url FROM help_gallery_images WHERE id = ?",
      [id],
    );
    if (!imageRows[0]) return false;
    const source = imageRows[0].image_url
      ? String(imageRows[0].image_url)
      : `/api/help/gallery/images/${encodeURIComponent(id)}/content`;
    const [articles] = await connection.execute("SELECT body FROM help_articles");
    if (articles.some((article) => extractHelpImageSources(String(article.body || "")).includes(source))) {
      throw Object.assign(
        new Error("Tento obrázok je vložený v článku. Najprv ho z článku odstráňte."),
        { status: 409 },
      );
    }
    const [result] = await connection.execute(
      "DELETE FROM help_gallery_images WHERE id = ?",
      [id],
    );
    return result.affectedRows > 0;
  } finally {
    connection.release();
  }
}

module.exports = {
  DEFAULT_HELP_ARTICLES,
  MAX_HELP_IMAGE_BYTES,
  createArticle,
  createGalleryCategory,
  createGalleryLink,
  createGalleryUpload,
  deleteArticle,
  deleteGalleryCategory,
  deleteGalleryImage,
  ensureSchema,
  extractHelpImageSources,
  getArticleImage,
  getGalleryImageContent,
  listGallery,
  listArticles,
  normalizeExternalImageUrl,
  normalizeHelpImage,
  normalizeHelpArticleInput,
  splitSqlStatements,
  validateHelpImageReferences,
  normalizeHelpUrl,
  updateGalleryCategory,
  updateGalleryImageCategory,
  updateArticle,
};
