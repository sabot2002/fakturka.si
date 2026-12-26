const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createNavbarContext() {
  let reloadCount = 0;
  const context = {
    CustomEvent: class CustomEvent {
      constructor(type, options) {
        this.type = type;
        this.detail = options?.detail;
      }
    },
    URLSearchParams,
    document: {
      addEventListener: () => {},
      getElementById: () => null,
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    window: {
      dispatchEvent: () => {},
      location: {
        pathname: "/quotation.html",
        search: "?id=document-123",
        reload: () => { reloadCount += 1; },
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/navbar.js"), "utf8"),
    context,
  );
  return {
    setGlobalAdminMode: context.setGlobalAdminMode,
    getReloadCount: () => reloadCount,
  };
}

test("does not reload a saved document while initializing admin mode", () => {
  const navbar = createNavbarContext();

  navbar.setGlobalAdminMode(false);

  assert.equal(navbar.getReloadCount(), 0);
});

test("reloads a saved document after an explicit admin mode change", () => {
  const navbar = createNavbarContext();

  navbar.setGlobalAdminMode(true, Date.now() + 60_000, true);

  assert.equal(navbar.getReloadCount(), 1);
});
