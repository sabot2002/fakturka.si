const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const publicDirectory = path.join(__dirname, "../public");

function createElement(tagName) {
  return {
    tagName,
    children: [],
    dataset: {},
    textContent: "",
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute(name, value) {
      this[name] = value;
    },
  };
}

test("help page is in shared navigation and loads shared page scripts", () => {
  const html = fs.readFileSync(path.join(publicDirectory, "help.html"), "utf8");
  const navbar = fs.readFileSync(path.join(publicDirectory, "navbar.js"), "utf8");

  assert.match(navbar, /href="\/help\.html"[^>]*>❔ Pomoc/);
  assert.match(html, /id="helpArticles"/);
  assert.match(html, /id="addHelpArticleButton"/);
  assert.match(html, /id="openHelpGalleryButton"/);
  assert.match(html, /id="helpEditorForm"/);
  assert.match(html, /id="helpGalleryDialog"/);
  assert.match(html, /id="insertHelpImageButton"/);
  assert.match(html, /id="helpGalleryUploadForm"/);
  assert.match(html, /id="helpGalleryLinkForm"/);
  assert.match(html, /id="helpGalleryCategoryForm"/);
  assert.ok(html.indexOf('id="cancelHelpEditorButton"') < html.indexOf('id="helpArticleTitle"'));
  assert.ok(html.indexOf('id="saveHelpArticleButton"') < html.indexOf('id="helpArticleTitle"'));
  assert.match(html, /<script src="\/navbar\.js"><\/script>/);
  assert.match(html, /<script src="\/appVersion\.js"><\/script>/);
  assert.match(html, /<script src="\/help\.js"><\/script>/);
});

test("help article rendering uses text nodes and does not render unsafe links", () => {
  const container = createElement("section");
  const context = {
    URL,
    window: { location: { origin: "http://localhost:8080" } },
    document: {
      addEventListener() {},
      getElementById: (id) => {
        assert.equal(id, "helpArticles");
        return container;
      },
      createElement,
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDirectory, "help.js"), "utf8"), context);
  vm.runInContext(`
    helpArticles = [
      { id: "builtin", title: "<img src=x>", body: "Doslovný text", isBuiltin: true, hasImage: true, linkLabel: "Návod", linkUrl: "/dashboard.html" },
      { id: "custom", title: "Moje poznámka", body: "Text", isBuiltin: false, linkLabel: "Nebezpečný odkaz", linkUrl: "javascript:alert(1)" }
    ];
    renderHelpArticles();
  `, context);

  assert.equal(container.children.length, 2);
  assert.equal(container.children[0].children[0].children[0].textContent, "<img src=x>");
  assert.equal(container.children[0].children[2].src, "/api/help/articles/builtin/image");
  assert.equal(container.children[0].children[3].href, "/dashboard.html");
  assert.equal(container.children[0].children[0].children.length, 2);
  assert.equal(container.children[0].children[0].children[1].children[0].dataset.helpAction, "edit");
  assert.equal(container.children[0].children[0].children[1].children.length, 1);
  assert.equal(container.children[1].children.some((child) => child.tagName === "a"), false);
  assert.equal(container.children[1].children[0].children[1].children.length, 2);
});

test("help article body inserts only its own uploaded image and leaves other HTML as text", () => {
  const container = createElement("section");
  const context = {
    URL,
    window: { location: { origin: "http://localhost:8080" } },
    document: {
      addEventListener() {},
      getElementById: () => container,
      createElement,
      createTextNode: (text) => ({ tagName: "#text", textContent: text }),
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDirectory, "help.js"), "utf8"), context);
  vm.runInContext(`
    helpArticles = [{
      id: "article-1",
      title: "Fotografia",
      body: 'Pred <img src="/api/help/articles/article-1/image" alt="&quot;Popis&quot;"/> po <img src="https://evil.example/x" alt="cudzí"/>',
      isBuiltin: true,
      hasImage: true
    }];
    renderHelpArticles();
  `, context);

  const body = container.children[0].children[1];
  assert.equal(body.children[1].tagName, "img");
  assert.equal(body.children[1].src, "/api/help/articles/article-1/image");
  assert.equal(body.children[1].alt, "\"Popis\"");
  assert.equal(body.children[3].tagName, "#text");
  assert.match(body.children[3].textContent, /https:\/\/evil\.example/);
  assert.equal(container.children[0].children.filter((child) => child.className === "help-article-image").length, 0);
});

test("help page renders only gallery-listed external image URLs", () => {
  const container = createElement("section");
  const context = {
    URL,
    window: { location: { origin: "http://localhost:8080" } },
    document: {
      addEventListener() {},
      getElementById: () => container,
      createElement,
      createTextNode: (text) => ({ tagName: "#text", textContent: text }),
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDirectory, "help.js"), "utf8"), context);
  vm.runInContext(`
    helpGalleryImages = [{ id: "ext", source: "https://images.example/pic.jpg?size=large&width=800", altText: "Galéria" }];
    helpArticles = [{
      id: "article-2",
      title: "Externá fotografia",
      body: '<img src="https://images.example/pic.jpg?size=large&amp;width=800" alt="Galéria"/> <img src="https://evil.example/track.jpg" alt="Neznámy"/>',
      isBuiltin: true
    }];
    renderHelpArticles();
  `, context);

  const body = container.children[0].children[1];
  assert.equal(body.children[1].tagName, "img");
  assert.equal(body.children[1].referrerPolicy, "no-referrer");
  assert.match(body.children[3].textContent, /evil\.example/);
});

test("gallery displays multiple categorized local and external images with inline selection controls", () => {
  const elements = {
    helpGalleryFilter: createElement("select"),
    helpGalleryUploadForm: { elements: { categoryId: createElement("select") } },
    helpGalleryLinkForm: { elements: { categoryId: createElement("select") } },
    helpGalleryCategories: createElement("div"),
    helpGalleryItems: createElement("section"),
  };
  const context = {
    URL,
    window: { location: { origin: "http://localhost:8080" } },
    document: {
      addEventListener() {},
      getElementById: (id) => elements[id],
      createElement,
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDirectory, "help.js"), "utf8"), context);
  vm.runInContext(`
    helpGalleryCategories = [{ id: "cat-1", name: "Návody" }];
    helpGalleryImages = [
      { id: "local", title: "Lokálna", altText: "Snímka", source: "/api/help/gallery/images/local/content", categoryId: "cat-1", isExternal: false },
      { id: "external", title: "Externá", altText: "Graf", source: "https://images.example/graph.jpg", categoryId: "", isExternal: true }
    ];
    helpGallerySelectMode = true;
    renderHelpGallery();
  `, context);

  assert.equal(elements.helpGalleryCategories.children.length, 1);
  assert.equal(elements.helpGalleryItems.children.length, 2);
  assert.equal(elements.helpGalleryItems.children[0].children[0].src, "/api/help/gallery/images/local/content");
  assert.equal(elements.helpGalleryItems.children[0].children[2].textContent, "Uložené v databáze");
  assert.equal(elements.helpGalleryItems.children[0].children[4].children[0].dataset.galleryAction, "insert-image");
  assert.equal(elements.helpGalleryItems.children[1].children[0].referrerPolicy, "no-referrer");
});

test("gallery insertion escapes image source and alternate text at the selected cursor", () => {
  const textArea = {
    value: "Začiatok koniec",
    selectionStart: 9,
    selectionEnd: 9,
    focus() {},
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };
  const context = {
    URL,
    window: { location: { origin: "http://localhost:8080" } },
    document: {
      addEventListener() {},
      getElementById: () => textArea,
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDirectory, "help.js"), "utf8"), context);
  vm.runInContext(
    `insertGalleryImageAtCursor({ source: "https://images.example/pic.jpg?x=1&y=2", altText: 'A "quoted" & marked image' })`,
    context,
  );

  assert.equal(
    textArea.value,
    'Začiatok <img src="https://images.example/pic.jpg?x=1&amp;y=2" alt="A &quot;quoted&quot; &amp; marked image"/>koniec',
  );
});
