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

function createMenuContext(authStatus) {
  let menuHtml = "";
  const backupMenuLink = {
    style: {},
    dataset: { adminAccount: authStatus.user?.isAdmin === true ? "true" : "false" },
  };
  const userMenuContainer = {
    querySelector: () => ({ style: {} }),
  };
  const documentNumberingButton = { addEventListener: () => {} };
  const navLinks = { appendChild: () => {} };
  const context = {
    CustomEvent: class CustomEvent {},
    Date,
    URLSearchParams,
    document: {
      addEventListener: () => {},
      querySelector: () => navLinks,
      getElementById: (id) => id === "backupMenuLink" ? backupMenuLink : null,
      createElement: () => ({
        set innerHTML(value) {
          menuHtml = value;
        },
        get firstElementChild() {
          return {
            querySelector: (selector) => selector === ".user-menu-container"
              ? userMenuContainer
              : documentNumberingButton,
          };
        },
      }),
    },
    fetch: async () => ({ json: async () => authStatus }),
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    window: {
      dispatchEvent: () => {},
      location: { pathname: "/", search: "", reload: () => {} },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/navbar.js"), "utf8"),
    context,
  );
  return {
    renderUserMenu: context.renderUserMenu,
    setGlobalAdminMode: context.setGlobalAdminMode,
    getMenuHtml: () => menuHtml,
    getBackupMenuDisplay: () => backupMenuLink.style.display,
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

test("shows backup menu for the administrator account even when admin mode is locked", async () => {
  const navbar = createMenuContext({
    loggedIn: true,
    user: { name: "Administrátor", isAdmin: true },
    adminUnlockedUntil: null,
  });

  await navbar.renderUserMenu();

  assert.match(navbar.getMenuHtml(), /href="\/backup\.html"/);
  assert.equal(navbar.getBackupMenuDisplay(), "block");
});

test("shows the numbering preview button beside Lock / Unlock", async () => {
  const navbar = createMenuContext({
    loggedIn: true,
    user: { name: "Používateľ", isAdmin: false },
    adminUnlockedUntil: null,
  });

  await navbar.renderUserMenu();

  assert.match(navbar.getMenuHtml(), /id="globalAdminBtn"[\s\S]*id="documentNumberingBtn"/);
  assert.match(navbar.getMenuHtml(), /Číslovanie/);
  assert.match(navbar.getMenuHtml(), /href="\/help\.html"[^>]*>❔ Pomoc/);
});

test("updates backup menu visibility immediately when regular user's admin mode changes", async () => {
  const lockedUser = createMenuContext({
    loggedIn: true,
    user: { name: "Používateľ", isAdmin: false },
    adminUnlockedUntil: null,
  });
  const unlockedUser = createMenuContext({
    loggedIn: true,
    user: { name: "Používateľ", isAdmin: false },
    adminUnlockedUntil: Date.now() + 60_000,
  });

  await lockedUser.renderUserMenu();
  await unlockedUser.renderUserMenu();

  assert.equal(lockedUser.getBackupMenuDisplay(), "none");
  assert.equal(unlockedUser.getBackupMenuDisplay(), "block");

  lockedUser.setGlobalAdminMode(true, Date.now() + 60_000);
  assert.equal(lockedUser.getBackupMenuDisplay(), "block");

  lockedUser.setGlobalAdminMode(false);
  assert.equal(lockedUser.getBackupMenuDisplay(), "none");
});
