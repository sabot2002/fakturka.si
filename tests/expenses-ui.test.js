const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function createElement(tagName = "div") {
  return {
    tagName,
    children: [],
    dataset: {},
    textContent: "",
    attributes: {},
    classList: {
      values: new Set(),
      add(...values) { values.forEach((value) => this.values.add(value)); },
      remove(...values) { values.forEach((value) => this.values.delete(value)); },
      toggle(value, force) {
        if (force) this.values.add(value);
        else this.values.delete(value);
      },
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...children) {
      this.children.push(...children);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(name, listener) {
      this.listeners ||= {};
      this.listeners[name] = listener;
    },
    querySelectorAll(selector) {
      return selector === "button" ? this.children.filter((child) => child.tagName === "button") : [];
    },
    replaceChildren(...children) {
      this.children = children;
    },
  };
}

test("expense actions are in the dialog toolbar above the scrolling detail", () => {
  const markup = fs.readFileSync(path.join(__dirname, "../public/dashboard.html"), "utf8");
  const headerStart = markup.indexOf('<div class="expenses-dialog-header">');
  const toolbarStart = markup.indexOf('<div class="expense-dialog-toolbar" role="toolbar"');
  const bodyStart = markup.indexOf('<div class="expenses-dialog-body">', toolbarStart);
  const documentPaneStart = markup.indexOf('<aside class="expense-document-pane"', bodyStart);

  assert.ok(headerStart >= 0);
  assert.ok(toolbarStart >= 0);
  assert.ok(bodyStart > toolbarStart);
  assert.ok(markup.includes('for="expensePaidAtInput">Dátum úhrady'));
  assert.ok(!markup.includes('<span class="expense-detail-label">Stav úhrady</span>'));
  assert.ok(markup.includes('id="expenseStateToggle"'));
  assert.ok(markup.includes('id="cancelExpenseStateButton"'));
  assert.ok(markup.includes('id="saveExpenseStateButton"'));
  assert.ok(!markup.includes("Označiť ako zaplatené"));
  assert.ok(!markup.includes('>Zmeniť stav ▾</button>'));
  assert.match(markup, /\.expense-payment-date input \{[^}]*width: 140px/);
  assert.ok(
    markup.indexOf('id="expensePaidAtInput"') < markup.indexOf('id="expenseStateToggle"'),
    "the date should remain before the status dropdown",
  );
  for (const id of [
    "expenseStateLabel",
    "expensePaidAtInput",
    "expenseStateToggle",
  ]) {
    const paymentIndex = markup.indexOf(`id="${id}"`);
    assert.ok(paymentIndex > headerStart && paymentIndex < toolbarStart, `${id} should stay in the header`);
  }
  for (const id of [
    "uploadExpenseDocumentButton",
    "exportExpenseDocumentsButton",
    "printExpenseAttachmentButton",
    "downloadExpenseXmlButton",
    "expenseDocumentSwitcher",
    "editExpenseButton",
  ]) {
    const actionIndex = markup.indexOf(`id="${id}"`);
    assert.ok(actionIndex > toolbarStart && actionIndex < bodyStart, `${id} should stay in the top toolbar`);
  }
  assert.ok(markup.indexOf('id="expenseDialogViewTabs"') > toolbarStart);
  assert.ok(markup.indexOf('id="expenseDialogViewTabs"') < bodyStart);
  assert.ok(markup.indexOf('id="expenseDocumentPreview"') > documentPaneStart);
});

test("small-screen expense tabs select either details or attachments", () => {
  const dialog = createElement();
  const detailsTab = createElement("button");
  const documentsTab = createElement("button");
  const elements = new Map([
    ["expenseDialog", dialog],
    ["expenseDetailsTab", detailsTab],
    ["expenseDocumentsTab", documentsTab],
  ]);
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext('setExpenseDialogView("documents")', context);
  assert.equal(dialog.dataset.expenseView, "documents");
  assert.equal(detailsTab.attributes["aria-selected"], "false");
  assert.equal(documentsTab.attributes["aria-selected"], "true");

  vm.runInContext('setExpenseDialogView("details")', context);
  assert.equal(dialog.dataset.expenseView, "details");
  assert.equal(detailsTab.attributes["aria-selected"], "true");
  assert.equal(documentsTab.attributes["aria-selected"], "false");
});

test("local saving and choosing a contact remain available without Fakturuj API", () => {
  const elements = new Map([
    ["manualExpenseSave", createElement("button")],
    ["openManualSupplierPicker", createElement("button")],
    ["manualExpenseSaveLocal", createElement("button")],
    ["manualExpenseForm", { dataset: { saving: "false" } }],
  ]);
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
    activeExpenseApiEnabled: false,
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext("updateManualExpenseSendAvailability()", context);

  assert.equal(elements.get("manualExpenseSave").disabled, true);
  assert.equal(elements.get("openManualSupplierPicker").disabled, false);
  assert.equal(elements.get("manualExpenseSaveLocal").disabled, false);
  assert.equal(elements.get("manualExpenseSaveLocal").hidden, false);
});

test("expense list includes invoices regardless of their API source", () => {
  const tableBody = createElement();
  const search = { value: "" };
  const context = {
    document: {
      addEventListener() {},
      createElement,
      createTextNode(text) { return { textContent: text }; },
      getElementById(id) {
        if (id === "expensesTableBody") return tableBody;
        if (id === "searchExpenses") return search;
        throw new Error(`Unexpected element: ${id}`);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    expenses = [
      {
        source: "MANUAL",
        localOnly: true,
        name: "Manuálne zadaná faktúra",
        issueDate: Date.UTC(2026, 11, 31),
        dueDate: Date.UTC(2027, 0, 15),
        price: 10,
        company: { title: "VERTIS s. r. o." },
        manualSupplier: { name: "Dodávateľ, s. r. o.", ico: "12345678", dic: "2020304050" }
      },
      { source: "EMAIL", name: "Faktúra prijatá e-mailom", price: 20 }
    ];
    renderExpenses();
  `, context);

  assert.equal(tableBody.children.length, 2);
  const firstNameCell = tableBody.children[0].children[1];
  assert.equal(firstNameCell.textContent, "");
  assert.equal(firstNameCell.children[0].textContent, "Dodávateľ, s. r. o.");
  assert.equal(firstNameCell.children[0].className, "expense-supplier-name");
  assert.equal(firstNameCell.children[1].textContent, "IČO 12345678 · DIČ 2020304050");
  assert.equal(firstNameCell.children[1].className, "muted expense-supplier-identifiers");
  assert.equal(firstNameCell.children[2].textContent, "Manuálne zadaná faktúra");
  assert.equal(firstNameCell.children[2].className, "expense-name-label");
  assert.equal(tableBody.children[0].children[0].children[0].className, "local-expense-warning");
  assert.equal(tableBody.children[0].children[5].children[0].textContent, "Uložené lokálne");
  assert.equal(tableBody.children[0].children[0].className, "expense-date-cell");
  assert.equal(tableBody.children[0].children[4].className, "expense-date-cell");
  const secondNameCell = tableBody.children[1].children[1];
  assert.equal(secondNameCell.children[0].textContent, "Dodávateľ nie je uvedený v údajoch z API");
  assert.equal(secondNameCell.children[1].textContent, "Faktúra prijatá e-mailom");
});

test("manual invoice entry is a single-page remote submission with a separate supplier row", () => {
  const markup = fs.readFileSync(path.join(__dirname, "../public/dashboard.html"), "utf8");
  const manualDialogStart = markup.indexOf('<dialog id="manualExpenseDialog"');
  const manualDialogEnd = markup.indexOf("</dialog>", manualDialogStart);
  const manualDialog = markup.slice(manualDialogStart, manualDialogEnd);
  assert.ok(markup.indexOf('id="manualExpenseButton"') < markup.indexOf('id="syncButton"'));
  assert.match(markup, /id="createExpenseContactButton"[^>]*>Vytvoriť kontakt/);
  assert.match(markup, /id="manualExpenseSave"[^>]*>Odoslať do Fakturuj\.si/);
  assert.match(markup, /id="manualExpenseSaveLocal"[^>]*>Uložiť lokálne/);
  assert.match(markup, /id="openManualSupplierPicker"[^>]*>Vložiť dodávateľa z kontaktov/);
  assert.match(markup, /id="createManualContactButton"[^>]*>Vytvoriť kontakt/);
  assert.match(markup, /id="manualContactDialog"/);
  assert.match(markup, /id="manualContactRoleClient"/);
  assert.match(markup, /id="manualContactRoleSupplier"/);
  assert.match(markup, /id="lookupManualContactIco"[^>]*>Doplniť podľa IČO/);
  assert.match(markup, /id="manualContactIco"[^>]*inputmode="numeric"/);
  for (const id of [
    "manualContactDefaultNote",
    "manualContactInternalNote",
    "manualContactFinalName",
    "manualContactFinalAddress",
    "manualContactFinalCity",
    "manualContactFinalZip",
    "manualContactCompanies",
  ]) {
    assert.match(markup, new RegExp(`id="${id}"`));
  }
  assert.match(markup, /\.local-expense-warning \{[^}]*animation:/);
  assert.doesNotMatch(manualDialog, /data-manual-step|Pokračovať|>Späť</);
  assert.match(markup, /id="manualSupplierIco"/);
  assert.match(markup, /id="manualExpenseFile"/);
  assert.match(markup, /id="manualExpenseNote"/);
  assert.match(markup, /#expensesTableBody \.expense-supplier-name \{ display: block/);
  assert.match(markup, /id="saveManualContact"[^>]*form="manualContactForm"/);
  for (const id of [
    "closeManualExpenseDialog",
    "closeManualContactDialog",
    "closeManualSupplierPicker",
    "closeExpenseDialog",
  ]) {
    assert.match(markup, new RegExp(`id="${id}" class="button button-danger"[^>]*>Zavrieť`));
  }
  assert.match(markup, /\.manual-contact-fields \{ display: grid; flex: 1/);
  assert.match(markup, /manual-contact-dialog #lookupManualContactIco \{ color: #245c2a; background: #e6f4e7/);
  assert.match(fs.readFileSync(path.join(__dirname, "../public/navbar.js"), "utf8"), /id="closeNumberingBtn" class="button-danger"/);
  assert.match(markup, /\.expense-date-cell \{ white-space: nowrap; \}/);
  assert.match(markup, /#expensesTableBody tr:nth-child\(even\)/);
  assert.match(markup, /#expensesTableBody tr:hover/);
  assert.doesNotMatch(markup, /Subjekt: \$\{expense\.company\.title\}/);
  assert.doesNotMatch(markup, /Zmazať z Fakturuj\.si/);
});

test("contact form sends notes, final-recipient fields, and company assignments", async () => {
  const ids = [
    "manualContactName",
    "manualContactIco",
    "manualContactDic",
    "manualContactIcDph",
    "manualContactAddress",
    "manualContactCity",
    "manualContactZip",
    "manualContactCountry",
    "manualContactEmail",
    "manualContactPhone",
    "manualContactIban",
    "manualContactSwift",
    "manualContactDefaultNote",
    "manualContactInternalNote",
    "manualContactFinalName",
    "manualContactFinalAddress",
    "manualContactFinalCity",
    "manualContactFinalZip",
  ];
  const elements = new Map(ids.map((id) => [id, { value: `${id}-value` }]));
  elements.set("manualContactRoleClient", { checked: true });
  elements.set("manualContactRoleSupplier", { checked: false });
  elements.set("manualContactForm", { dataset: {} });
  elements.set("manualContactStatus", createElement());
  elements.set("saveManualContact", { disabled: false });
  elements.set("manualContactDialog", { close() {} });
  elements.set("syncStatus", createElement());
  let request;
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
      querySelectorAll(selector) {
        assert.equal(selector, "#manualContactCompanies .manual-contact-company:checked");
        return [{ value: "company-1" }, { value: "company-2" }];
      },
    },
    fetch: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        json: async () => ({ client: { id: "client-1", name: "Nový kontakt", roles: ["client"] } }),
      };
    },
    activeExpenseCompanyId: "company-1",
    manualContactTargetExpense: false,
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  await vm.runInContext("saveManualContact({ preventDefault() {} })", context);

  const payload = JSON.parse(request.options.body);
  assert.equal(request.url, "/api/expenses/manual/contacts");
  assert.deepEqual(payload.allowedCompanies, ["company-1", "company-2"]);
  assert.equal(payload.defaultNote, "manualContactDefaultNote-value");
  assert.equal(payload.internalNote, "manualContactInternalNote-value");
  assert.equal(payload.finalName, "manualContactFinalName-value");
  assert.equal(payload.finalAddress, "manualContactFinalAddress-value");
  assert.equal(payload.finalCity, "manualContactFinalCity-value");
  assert.equal(payload.finalZip, "manualContactFinalZip-value");
});

test("contact lookup by IČO fills missing registry fields without overwriting user input", async () => {
  const values = {
    manualContactName: "",
    manualContactIco: "31322832",
    manualContactDic: "ručne zadané DIČ",
    manualContactIcDph: "",
    manualContactAddress: "",
    manualContactCity: "",
    manualContactZip: "",
    manualContactCountry: "Slovensko",
  };
  const fields = new Map(Object.entries(values).map(([id, value]) => [id, { value }]));
  const status = createElement();
  const button = { disabled: false };
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (id === "manualContactStatus") return status;
        if (id === "lookupManualContactIco") return button;
        if (!fields.has(id)) throw new Error(`Unexpected element: ${id}`);
        return fields.get(id);
      },
    },
    fetch: async (url, options) => {
      assert.equal(url, "https://api.subjekt.sk/v1/entity/31322832?country=sk");
      assert.ok(options.signal);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ico: "31322832",
          name: "SLOVNAFT, a.s.",
          dic: "2020372640",
          ic_dph: "SK7120001713",
          address: {
            street: "Vlčie hrdlo",
            building_no: "1",
            city: "Bratislava",
            zip: "82412",
            country: "SK",
          },
          source_country: "sk",
          source_system: "rpo",
          dic_source_system: "fs",
        }),
      };
    },
    AbortController: class {
      constructor() { this.signal = {}; }
      abort() {}
    },
    window: { setTimeout() { return 1; }, clearTimeout() {} },
    Date,
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  await vm.runInContext("lookupManualContactByIco()", context);

  assert.equal(fields.get("manualContactName").value, "SLOVNAFT, a.s.");
  assert.equal(fields.get("manualContactDic").value, "ručne zadané DIČ");
  assert.equal(fields.get("manualContactIcDph").value, "SK7120001713");
  assert.equal(fields.get("manualContactAddress").value, "Vlčie hrdlo 1");
  assert.equal(fields.get("manualContactCity").value, "Bratislava");
  assert.equal(fields.get("manualContactZip").value, "82412");
  assert.match(status.textContent, /Subjekt API \(SK, IČO 31322832\)/);
  assert.match(status.textContent, /RPO; DIČ\/IČ DPH: Finančná správa SR/);
  assert.match(status.textContent, /načítané \d{1,2}\.\s?\d{1,2}\.\s?\d{4}/);
  assert.equal(button.disabled, false);
});

test("contact lookup handles invalid IČO, not-found, and rate-limit responses", async () => {
  const ico = { value: "123" };
  const status = createElement();
  const button = { disabled: false };
  let responseStatus = 404;
  let requestCount = 0;
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (id === "manualContactIco") return ico;
        if (id === "manualContactStatus") return status;
        if (id === "lookupManualContactIco") return button;
        return { value: "" };
      },
    },
    fetch: async () => {
      requestCount += 1;
      return {
        ok: false,
        status: responseStatus,
        headers: { get: () => "30" },
      };
    },
    AbortController: class {
      constructor() { this.signal = {}; }
      abort() {}
    },
    window: { setTimeout() { return 1; }, clearTimeout() {} },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );

  await vm.runInContext("lookupManualContactByIco()", context);
  assert.match(status.textContent, /8-miestne slovenské IČO/);
  assert.equal(requestCount, 0);

  ico.value = "31322832";
  await vm.runInContext("lookupManualContactByIco()", context);
  assert.match(status.textContent, /nenašlo.*nepotvrdzuje neexistenciu firmy/);

  responseStatus = 429;
  await vm.runInContext("lookupManualContactByIco()", context);
  assert.match(status.textContent, /limit požiadaviek.*30 sek/);
  assert.equal(button.disabled, false);
});

test("manual expense drafts appear in the global menu and cannot be discarded after submission starts", () => {
  const key = "draft_expense_company-1_0123456789abcdef01234567";
  const navLinks = createElement();
  const storage = {
    [key]: JSON.stringify({
      draftId: "0123456789abcdef01234567",
      companyId: "company-1",
      companyName: "Vertis",
      payload: {
        name: "Faktúra za služby",
        supplier: { name: "Dodávateľ" },
        supplierInvoiceNumber: "FA-1",
      },
      submissionUncertain: true,
    }),
    getItem(storageKey) { return this[storageKey] || null; },
    removeItem(storageKey) { delete this[storageKey]; },
  };
  const context = {
    CustomEvent: class CustomEvent {},
    URLSearchParams,
    document: {
      addEventListener() {},
      querySelector: () => navLinks,
      getElementById: () => null,
      createElement,
    },
    localStorage: storage,
    window: { confirm: () => true, alert() {} },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/navbar.js"), "utf8"),
    context,
  );
  context.renderGlobalDrafts();

  const [menu] = navLinks.children;
  const content = menu.children[1];
  const [item] = content.children;
  const [link, deleteButton] = item.children;
  assert.match(link.href, /^\/dashboard\.html\?expenseDraft=/);
  const draftRoute = new URL(link.href, "http://localhost");
  assert.equal(draftRoute.searchParams.get("expenseDraft"), key);
  assert.equal(draftRoute.searchParams.get("tab"), "expenses");
  assert.equal(draftRoute.searchParams.get("companyId"), "company-1");
  assert.equal(link.children[0].textContent, "Dodávateľ");
  assert.match(link.children[1].textContent, /Prijatá faktúra · č\. FA-1 · Vertis/);
  assert.equal(deleteButton.disabled, true);
});

test("expense draft restoration opens the draft even when the expense list cannot load", async () => {
  const key = "draft_expense_company-1_0123456789abcdef01234567";
  const draft = {
    draftId: "0123456789abcdef01234567",
    companyId: "company-1",
    payload: { name: "Rozpracovaná faktúra", supplier: { name: "Dodávateľ" } },
  };
  const companySelector = {
    value: "company-1",
    options: [{ value: "company-1" }],
  };
  const status = createElement();
  let openedDraft;
  const context = {
    URLSearchParams,
    document: {
      addEventListener() {},
      getElementById(id) {
        if (id === "syncStatus") return status;
        throw new Error(`Unexpected element: ${id}`);
      },
    },
    localStorage: {
      getItem(storageKey) { return storageKey === key ? JSON.stringify(draft) : null; },
      setItem() {},
    },
    window: { location: { search: `?expenseDraft=${encodeURIComponent(key)}` } },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  context.loadExpenses = async () => { throw new Error("Dočasná chyba API"); };
  context.openManualExpenseDialog = (expense, restoredDraft) => {
    openedDraft = { expense, key: restoredDraft.key, draftId: restoredDraft.draftId };
  };

  const restored = await vm.runInContext(
    "restoreManualExpenseDraftFromQuery(companySelector)",
    Object.assign(context, { companySelector }),
  );

  assert.equal(restored, true);
  assert.deepEqual(openedDraft, { expense: null, key, draftId: draft.draftId });
  assert.match(status.textContent, /rozpracovanú faktúru otvorím: Dočasná chyba API/);
});

test("expense detail previews archived PDFs and provides a download link", () => {
  const preview = createElement();
  const list = createElement();
  const switcher = createElement();
  const downloadXmlButton = createElement("a");
  const exportButton = createElement("button");
  const elements = new Map([
    ["expenseDocumentPreview", preview],
    ["expenseDocumentList", list],
    ["expenseDocumentSwitcher", switcher],
    ["downloadExpenseXmlButton", downloadXmlButton],
    ["exportExpenseDocumentsButton", exportButton],
    ["printExpenseAttachmentButton", createElement("button")],
  ]);
  const context = {
    document: {
      addEventListener() {},
      createElement(tagName) {
        return createElement(tagName);
      },
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    renderExpenseDocumentPane(
      { file: "remote.pdf" },
      [{ id: "archive-id", filename: "faktura.pdf", contentType: "application/pdf" }]
    );
  `, context);

  assert.equal(preview.children[0].tagName, "iframe");
  assert.equal(preview.children[0].src, "/api/expenses/attachments/archive-id/content");
  assert.equal(list.children[0].children[0].textContent, "faktura.pdf");
  assert.equal(
    list.children[0].children[1].href,
    "/api/expenses/attachments/archive-id/content?download=1",
  );
  assert.equal(exportButton.disabled, false);
  assert.equal(downloadXmlButton.hidden, true);
  assert.equal(elements.get("printExpenseAttachmentButton").disabled, false);
  assert.equal(elements.get("printExpenseAttachmentButton").dataset.attachmentId, "archive-id");
});

test("print attachment opens the archived file in a printable frame", () => {
  const button = createElement("button");
  const status = createElement();
  let appendedFrame;
  let printCalled = false;
  const frame = createElement("iframe");
  frame.contentWindow = {
    addEventListener() {},
    focus() {},
    print() { printCalled = true; },
  };
  frame.remove = () => {};
  const context = {
    document: {
      addEventListener() {},
      createElement(tagName) {
        assert.equal(tagName, "iframe");
        return frame;
      },
      body: {
        appendChild(element) {
          appendedFrame = element;
          element.listeners.load();
        },
      },
      getElementById(id) {
        if (id === "printExpenseAttachmentButton") return button;
        if (id === "expenseDialogStatus") return status;
        throw new Error(`Unexpected element: ${id}`);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    activeExpenseDetail = { remoteId: "expense-1" };
    expenseAttachments = [
      { id: "archived-pdf", remoteId: "expense-1", filename: "faktura.pdf", contentType: "application/pdf" }
    ];
    document.getElementById("printExpenseAttachmentButton").dataset.attachmentId = "archived-pdf";
    printExpenseAttachment();
  `, context);

  assert.equal(appendedFrame.src, "/api/expenses/attachments/archived-pdf/content");
  assert.equal(appendedFrame.title, "Tlač prílohy faktura.pdf");
  assert.equal(printCalled, true);
});

test("expense details group invoice values and use readable payment labels", () => {
  const ids = [
    "expenseDetailsList",
    "expenseDocumentPreview",
    "expenseDocumentList",
    "expenseDocumentSwitcher",
    "downloadExpenseXmlButton",
    "exportExpenseDocumentsButton",
    "printExpenseAttachmentButton",
    "saveExpenseLocalNote",
    "expenseLocalNote",
    "expenseLocalNoteStatus",
    "expenseStateLabel",
    "expensePaidAtInput",
    "expenseStateToggle",
    "expenseStateMenu",
    "expenseStateOptions",
    "cancelExpenseStateButton",
    "saveExpenseStateButton",
    "editExpenseButton",
  ];
  const elements = new Map(ids.map((id) => [id, createElement()]));
  const stateOptions = elements.get("expenseStateOptions");
  for (const state of ["NOT_PAID", "PARTIALLY_PAID", "PAID"]) {
    const option = createElement("button");
    option.dataset.expenseState = state;
    stateOptions.appendChild(option);
  }
  const context = {
    document: {
      addEventListener() {},
      createElement,
      querySelectorAll(selector) {
        return selector === "[data-expense-state]" ? stateOptions.children : [];
      },
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    expenses = [];
    expenseAttachments = [];
    activeExpenseDetail = {
      name: "Faktúra dodávateľa",
      type: "RECEIVED_INVOICE",
      source: "EMAIL",
      company: {
        title: "VERTIS s. r. o.",
        ico: "57515484",
        iban: "SK8983300000002103459884",
      },
      price: 24,
      currency: "EUR",
      vatAmount: 0,
      paymentMethod: "BANK_TRANSFER",
      state: "NOT_PAID",
      issueDate: Date.UTC(2026, 11, 27),
      deliveryDate: Date.UTC(2026, 11, 27),
      dueDate: Date.UTC(2027, 0, 10),
      description: "Automatické rozpoznanie z e-mailu",
      file: "remote.pdf"
    };
    renderExpenseDetail();
  `, context);

  const sections = elements.get("expenseDetailsList").children;
  assert.deepEqual(sections.slice(0, 3).map((section) => section.children[0].textContent), [
    "Doklad",
    "Položky",
    "Suma a úhrada",
  ]);
  const datesSection = sections.find((section) => section.children[0].textContent === "Dátumy");
  assert.equal(datesSection.children[1].className, "expense-detail-grid expense-date-grid");
  assert.equal(datesSection.children[1].children.length, 3);
  assert.match(sections[1].children[1].textContent,
    /Rozpis položiek nie je dostupný v údajoch vrátených cez API/);
  const paymentSection = sections[2].children[1];
  const ibanField = sections[0].children[1].children.find(
    (field) => field.children[0].textContent === "IBAN dodávateľa",
  );
  assert.equal(ibanField.children[1].textContent,
    "Doklad prišiel e-mailom. IBAN overte u dodávateľa");
  const paymentMethod = paymentSection.children.find(
    (field) => field.children[0].textContent === "Spôsob úhrady",
  );
  assert.equal(paymentMethod.children[1].textContent, "Bankový prevod");
  assert.equal(elements.get("expenseStateLabel").textContent, "Nezaplatené");
  assert.equal(elements.get("expenseStateMenu").hidden, true);
  assert.equal(elements.get("expenseStateToggle").disabled, false);
  assert.equal(elements.get("expensePaidAtInput").disabled, false);
  assert.equal(elements.get("saveExpenseStateButton").disabled, true);
  assert.equal(stateOptions.children[0].attributes["aria-pressed"], "true");
  vm.runInContext(`
    setExpenseStateMenu(true);
    setPendingExpenseState("PARTIALLY_PAID");
  `, context);
  assert.equal(elements.get("expenseStateMenu").hidden, false);
  assert.equal(elements.get("saveExpenseStateButton").disabled, false);
  assert.equal(stateOptions.children[1].attributes["aria-pressed"], "true");
  vm.runInContext("setExpenseStateMenu(false)", context);
  assert.equal(elements.get("expenseStateMenu").hidden, true);
  assert.equal(elements.get("saveExpenseStateButton").disabled, true);
  assert.equal(stateOptions.children[0].attributes["aria-pressed"], "true");
  assert.equal(elements.get("printExpenseAttachmentButton").disabled, true);
  assert.equal(elements.get("expenseDocumentPreview").children[0].textContent,
    "Fakturuj.si eviduje súbor, ale cez API ho nemožno stiahnuť. Stiahnite ho vo Fakturuj.si a nahrajte do lokálneho archívu.");

  vm.runInContext(`
    activeExpenseDetail = {
      name: "E-faktúra",
      type: "RECEIVED_INVOICE",
      source: "PEPPOL",
      company: { title: "Dodávateľ", iban: "SK8983300000002103459884" },
      state: "PARTIALLY_PAID"
    };
    renderExpenseDetail();
  `, context);
  const peppolIbanField = elements.get("expenseDetailsList").children[0].children[1].children.find(
    (field) => field.children[0].textContent === "IBAN dodávateľa",
  );
  assert.equal(peppolIbanField.children[1].textContent, "SK8983300000002103459884");
  assert.equal(elements.get("editExpenseButton").hidden, true);
  assert.equal(elements.get("expenseStateToggle").disabled, true);
  assert.equal(elements.get("expensePaidAtInput").disabled, true);
  assert.equal(elements.get("saveExpenseStateButton").disabled, true);
  assert.equal(elements.get("expenseLocalNote").disabled, false);
  assert.equal(elements.get("saveExpenseLocalNote").disabled, false);

  vm.runInContext(`
    activeExpenseDetail = {
      name: "Manuálna faktúra",
      source: "API",
      localManualMetadata: {},
      state: "PAID",
      paidAt: Date.UTC(2026, 11, 20)
    };
    renderExpenseDetail();
  `, context);
  assert.equal(elements.get("editExpenseButton").hidden, true);
  assert.equal(elements.get("expenseStateToggle").disabled, true);
  assert.equal(elements.get("expensePaidAtInput").disabled, true);
  assert.equal(elements.get("saveExpenseStateButton").disabled, true);
  assert.equal(elements.get("expenseLocalNote").disabled, true);
  assert.equal(elements.get("saveExpenseLocalNote").disabled, true);
});

test("Peppol XML is the default preview and an archived PDF can be selected", async () => {
  const preview = createElement();
  const switcher = createElement();
  const elements = new Map([
    ["expenseDocumentPreview", preview],
    ["expenseDocumentList", createElement()],
    ["expenseDocumentSwitcher", switcher],
    ["downloadExpenseXmlButton", createElement("a")],
    ["exportExpenseDocumentsButton", createElement("button")],
    ["printExpenseAttachmentButton", createElement("button")],
  ]);
  const context = {
    activeExpenseCompanyId: "company-1",
    fetch: async (url) => {
      assert.equal(url, "/api/expenses/expense-1/peppol/preview?companyId=company-1");
      return {
        ok: true,
        json: async () => ({
          preview: {
            type: "Invoice",
            number: "2026-01",
            issueDate: "2026-12-01",
            currency: "EUR",
            supplier: { name: "Dodávateľ" },
            customer: { name: "Odberateľ" },
            items: [],
            totals: { payable: 20 },
          },
        }),
      };
    },
    document: {
      addEventListener() {},
      createElement,
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    activeExpenseCompanyId = "company-1";
    renderExpenseDocumentPane(
      { remoteId: "expense-1" },
      [
        { id: "peppol-xml", filename: "invoice.xml", sourceType: "PEPPOL_XML", contentType: "application/xml" },
        { id: "local-pdf", filename: "invoice.pdf", contentType: "application/pdf" }
      ]
    );
  `, context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(switcher.children.length, 2);
  assert.equal(switcher.children[0].textContent, "Faktúra z XML");
  assert.equal(switcher.children[0].attributes["aria-pressed"], "true");
  assert.equal(elements.get("downloadExpenseXmlButton").hidden, false);
  assert.equal(preview.children[0].children[0].textContent, "Faktúra 2026-01");

  switcher.children[1].listeners.click();
  assert.equal(switcher.children[1].attributes["aria-pressed"], "true");
  assert.equal(preview.children[0].tagName, "iframe");
  assert.equal(preview.children[0].src, "/api/expenses/attachments/local-pdf/content");
});

test("expense detail renders item quantities, prices and VAT in a separate table", () => {
  const container = createElement();
  const context = {
    container,
    document: {
      addEventListener() {},
      createElement,
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    addExpenseItemsSection(container, [
      { name: "Servis", quantity: 2, unit: "ks", price: 10, vatRate: 23 }
    ], "EUR");
  `, context);

  const section = container.children[0];
  const tableBody = section.children[1].children[0].children[1];
  const cells = tableBody.children[0].children;
  assert.equal(section.children[0].textContent, "Položky");
  assert.deepEqual(cells.map((cell) => cell.textContent), [
    "Servis",
    "2 ks",
    context.formatMoney ? context.formatMoney(10, "EUR") : "10,00 €",
    "23 %",
    context.formatMoney ? context.formatMoney(20, "EUR") : "20,00 €",
  ]);
});

test("marking an expense paid sends the selected payment date to the app API", async () => {
  const elements = new Map([
    ["expensePaidAtInput", { value: "2026-12-28" }],
    ["saveExpenseStateButton", createElement()],
    ["expenseDialogStatus", createElement()],
  ]);
  const requests = [];
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
    fetch: async (...args) => {
      requests.push(args);
      return {
        ok: true,
        json: async () => ({ expense: { state: "PAID", paidAt: Date.UTC(2026, 11, 28) } }),
      };
    },
    window: { confirm: () => true },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    activeExpenseCompanyId = "company-1";
    activeExpenseDetail = { remoteId: "expense-1", state: "NOT_PAID" };
    renderExpenseDetail = () => {};
    loadExpenses = async () => {};
  `, context);
  await vm.runInContext('changeExpensePaymentState("PAID")', context);

  assert.equal(requests[0][0], "/api/expenses/expense-1/state");
  assert.equal(requests[0][1].method, "PATCH");
  assert.deepEqual(JSON.parse(requests[0][1].body), {
    companyId: "company-1",
    state: "PAID",
    paidAt: Date.UTC(2026, 11, 28),
  });
});

test("marking an expense partially paid does not send a completion date", async () => {
  const elements = new Map([
    ["expensePaidAtInput", { value: "2026-12-28" }],
    ["saveExpenseStateButton", createElement()],
    ["expenseDialogStatus", createElement()],
  ]);
  const requests = [];
  const context = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) throw new Error(`Unexpected element: ${id}`);
        return elements.get(id);
      },
    },
    fetch: async (...args) => {
      requests.push(args);
      return {
        ok: true,
        json: async () => ({ expense: { state: "PARTIALLY_PAID", paidAt: null } }),
      };
    },
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../public/expenses.js"), "utf8"),
    context,
  );
  vm.runInContext(`
    activeExpenseCompanyId = "company-1";
    activeExpenseDetail = { remoteId: "expense-1", state: "NOT_PAID" };
    renderExpenseDetail = () => {};
    loadExpenses = async () => {};
  `, context);
  await vm.runInContext('changeExpensePaymentState("PARTIALLY_PAID")', context);

  assert.deepEqual(JSON.parse(requests[0][1].body), {
    companyId: "company-1",
    state: "PARTIALLY_PAID",
  });
});
