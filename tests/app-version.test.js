const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { nextAppVersion } = require("../appVersion");

const publicDirectory = path.join(__dirname, "../public");

test("increments the two-digit app version", () => {
  assert.equal(nextAppVersion("1.00"), "1.01");
  assert.equal(nextAppVersion("1.09"), "1.10");
  assert.equal(nextAppVersion("1.99"), "1.100");
});

test("rejects malformed app versions", () => {
  assert.throws(() => nextAppVersion("1.0"), /Neplatná verzia aplikácie/);
});

test("adds and loads the version badge beside the shared navigation brand", async () => {
  class Element {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.attributes = {};
      this.parentElement = null;
      this.textContent = "";
    }

    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child, reference) {
      const index = this.children.indexOf(reference);
      child.parentElement = this;
      this.children.splice(index, 0, child);
      return child;
    }

    setAttribute(name, value) {
      this.attributes[name] = value;
    }

    find(predicate) {
      if (predicate(this)) return this;
      return this.children.map((child) => child.find(predicate)).find(Boolean) || null;
    }
  }

  const navigation = new Element("nav");
  const brand = new Element("a");
  brand.className = "top-nav-brand";
  navigation.appendChild(brand);
  const document = {
    querySelector: (selector) => selector === ".top-nav-brand"
      ? brand
      : navigation.find((element) => element.className === "top-nav-brand-group"),
    getElementById: (id) => navigation.find((element) => element.id === id),
    createElement: (tagName) => new Element(tagName),
  };
  const context = {
    document,
    fetch: async () => ({ ok: true, text: async () => "1.09" }),
    console,
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(publicDirectory, "appVersion.js"), "utf8"),
    context,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  const brandGroup = navigation.find((element) => element.className === "top-nav-brand-group");
  const version = navigation.find((element) => element.id === "appVersion");
  assert.ok(brandGroup);
  assert.equal(brand.parentElement, brandGroup);
  assert.equal(version.parentElement, brandGroup);
  assert.equal(version.textContent, "1.09");
  assert.equal(version.className, "top-nav-version");
});

test("loads the shared app version script on every page with the shared navigation", () => {
  const pages = fs.readdirSync(publicDirectory)
    .filter((file) => file.endsWith(".html"))
    .map((file) => ({
      file,
      content: fs.readFileSync(path.join(publicDirectory, file), "utf8"),
    }))
    .filter(({ content }) => content.includes('src="/navbar.js"'));

  assert.ok(pages.length > 0);
  for (const { file, content } of pages) {
    assert.match(content, /<script src="\/appVersion\.js"><\/script>/, `${file} must load shared version`);
  }
});
