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
    replaceChildren(...children) {
      this.children = children;
    },
  };
}

test("expense list includes invoices regardless of their API source", () => {
  const tableBody = createElement();
  const search = { value: "" };
  const context = {
    document: {
      addEventListener() {},
      createElement,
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
      { source: "MANUAL", name: "Manuálne zadaná faktúra", price: 10, company: { title: "VERTIS s. r. o." } },
      { source: "EMAIL", name: "Faktúra prijatá e-mailom", price: 20 }
    ];
    renderExpenses();
  `, context);

  assert.equal(tableBody.children.length, 2);
  assert.equal(tableBody.children[0].children[1].textContent, "Manuálne zadaná faktúra");
  assert.equal(tableBody.children[0].children[1].children[0].textContent, "Subjekt: VERTIS s. r. o.");
  assert.equal(tableBody.children[1].children[1].textContent, "Faktúra prijatá e-mailom");
});

test("expense detail previews archived PDFs and provides a download link", () => {
  const preview = createElement();
  const list = createElement();
  const context = {
    document: {
      addEventListener() {},
      createElement(tagName) {
        return createElement(tagName);
      },
      getElementById(id) {
        if (id === "expenseDocumentPreview") return preview;
        if (id === "expenseDocumentList") return list;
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
});

test("expense details group invoice values and use readable payment labels", () => {
  const ids = [
    "expenseDetailsList",
    "expenseDocumentPreview",
    "expenseDocumentList",
    "expenseStateBadge",
    "expensePaidAtText",
    "expensePaidAtInput",
    "expenseMarkPaidControls",
    "markExpensePaidButton",
    "markExpenseUnpaidButton",
    "editExpenseButton",
    "deleteExpenseButton",
  ];
  const elements = new Map(ids.map((id) => [id, createElement()]));
  const context = {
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
    expenses = [];
    expenseAttachments = [];
    activeExpenseDetail = {
      name: "Faktúra dodávateľa",
      type: "RECEIVED_INVOICE",
      source: "EMAIL",
      company: { title: "VERTIS s. r. o.", ico: "57515484" },
      price: 24,
      currency: "EUR",
      vatAmount: 0,
      paymentMethod: "BANK_TRANSFER",
      state: "NOT_PAID",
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
  assert.match(sections[1].children[1].textContent,
    /Rozpis položiek nie je dostupný v údajoch vrátených cez API/);
  const paymentSection = sections[2].children[1];
  const paymentMethod = paymentSection.children.find(
    (field) => field.children[0].textContent === "Spôsob úhrady",
  );
  assert.equal(paymentMethod.children[1].textContent, "Bankový prevod");
  assert.equal(elements.get("expenseStateBadge").textContent, "Nezaplatené");
  assert.equal(elements.get("expenseMarkPaidControls").hidden, false);
  assert.equal(elements.get("markExpenseUnpaidButton").hidden, true);
  assert.equal(elements.get("expenseDocumentPreview").children[0].textContent,
    "Fakturuj.si eviduje súbor, ale API dokumentácia zatiaľ nepotvrdzuje jeho stiahnutie. Na lokálnu archiváciu ho stiahnite vo Fakturuj.si alebo zapnite IMAP archív.");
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
    ["markExpensePaidButton", createElement()],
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
