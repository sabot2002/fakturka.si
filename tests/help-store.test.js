const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  DEFAULT_HELP_ARTICLES,
  MAX_HELP_IMAGE_BYTES,
  extractHelpImageSources,
  normalizeExternalImageUrl,
  normalizeHelpArticleInput,
  normalizeHelpImage,
  normalizeHelpUrl,
  splitSqlStatements,
} = require("../helpStore");

test("built-in help articles cover the main pages and include navigation links", () => {
  assert.ok(DEFAULT_HELP_ARTICLES.length >= 6);
  assert.ok(DEFAULT_HELP_ARTICLES.every((article) => article.slug && article.title && article.body));
  assert.ok(DEFAULT_HELP_ARTICLES.some((article) => article.linkUrl === "/dashboard.html?tab=expenses"));
  assert.ok(DEFAULT_HELP_ARTICLES.every((article) => article.id.startsWith("builtin-")));
});

test("help articles accept internal and HTTP(S) links and fill a missing link label", () => {
  assert.equal(normalizeHelpUrl("/dashboard.html?tab=expenses"), "/dashboard.html?tab=expenses");
  assert.equal(normalizeHelpUrl("https://example.com/help"), "https://example.com/help");
  assert.deepEqual(normalizeHelpArticleInput({
    title: "Postup",
    body: "Prvý krok\nDruhý krok",
    linkUrl: "/dashboard.html",
  }), {
    title: "Postup",
    body: "Prvý krok\nDruhý krok",
    linkLabel: "Otvoriť odkaz",
    linkUrl: "/dashboard.html",
  });
});

test("help articles reject unsafe links, missing fields, and oversized text", () => {
  for (const link of [
    "javascript:alert(1)",
    "//example.com/path",
    "https://user:password@example.com/",
    "example.com/path",
  ]) {
    assert.throws(() => normalizeHelpUrl(link), { status: 400 });
  }
  assert.throws(() => normalizeHelpArticleInput({ title: " ", body: "Text" }), { status: 400 });
  assert.throws(() => normalizeHelpArticleInput({ title: "Nadpis", body: "" }), { status: 400 });
  assert.throws(() => normalizeHelpArticleInput({
    title: "Nadpis",
    body: "Text",
    linkLabel: "Otvoriť",
  }), { status: 400 });
  assert.throws(() => normalizeHelpArticleInput({
    title: "x".repeat(181),
    body: "Text",
  }), { status: 400 });
});

test("help photos are accepted by detected JPEG, PNG, and WebP content with a 5 MB limit", () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(normalizeHelpImage({ buffer: png }), { buffer: png, mimeType: "image/png" });
  assert.equal(normalizeHelpImage({
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]),
  }).mimeType, "image/jpeg");
  assert.equal(normalizeHelpImage({
    buffer: Buffer.from("RIFF0000WEBP"),
  }).mimeType, "image/webp");
  assert.equal(normalizeHelpImage(null), null);
  assert.throws(() => normalizeHelpImage({
    buffer: Buffer.concat([png, Buffer.alloc(MAX_HELP_IMAGE_BYTES - png.length + 1)]),
  }), { status: 413 });
  assert.throws(() => normalizeHelpImage({ buffer: Buffer.from("%PDF-1.7") }), { status: 400 });
});

test("gallery accepts public HTTPS image URLs and article markup extracts only safe image attributes", () => {
  const url = "https://images.example/picture.jpg?size=large&width=800";
  assert.equal(normalizeExternalImageUrl(url), url);
  assert.equal(normalizeExternalImageUrl("https://images.example"), "https://images.example/");
  for (const invalidUrl of [
    "http://images.example/picture.jpg",
    "javascript:alert(1)",
    "https://user:pass@images.example/picture.jpg",
    "not-a-url",
  ]) {
    assert.throws(() => normalizeExternalImageUrl(invalidUrl), { status: 400 });
  }
  assert.deepEqual(extractHelpImageSources(
    `<img src="${url.replaceAll("&", "&amp;")}" alt="Fotografia"/>`,
  ), [url]);
  assert.throws(() => extractHelpImageSources(
    `<img src="${url}" alt="Fotografia" onerror="alert(1)"/>`,
  ), { status: 400 });
});

test("SQL migration parsing preserves semicolons inside quoted HTML entities", () => {
  const statements = splitSqlStatements(
    "SELECT '&amp;'; SELECT 'one;two'; SELECT `table;name`; -- comment; ignored\nSELECT 4;",
  );
  assert.equal(statements.length, 4);
  assert.equal(statements[0], "SELECT '&amp;'");
  assert.equal(statements[1], "SELECT 'one;two'");

  const galleryMigration = fs.readFileSync(
    path.join(__dirname, "../migrations/012_help_gallery.sql"),
    "utf8",
  );
  const galleryStatements = splitSqlStatements(galleryMigration);
  assert.equal(galleryStatements.length, 4);
  assert.match(galleryStatements[3], /'&amp;'/);
});
