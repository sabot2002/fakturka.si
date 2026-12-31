const EXPENSE_STATES = new Set(["NOT_PAID", "PARTIALLY_PAID", "PAID"]);
const PAYMENT_METHODS = new Set([
  "BANK_TRANSFER",
  "CASH",
  "CARD",
  "ONLINE_PAYMENT",
  "CASH_ON_DELIVERY",
  "CREDIT",
  "DIRECT_DEBIT",
  "QR_PAYMENT",
  "CHECK",
  "OTHER",
]);
const FACTURUJ_CURRENCIES = new Set([
  "EUR", "CZK", "USD", "GBP", "PLN", "HUF", "RON", "UAH", "CHF", "AUD",
  "BRL", "CAD", "CNY", "DKK", "HKD", "IDR", "ILS", "INR", "ISK", "JPY",
  "KRW", "MXN", "MYR", "NOK", "NZD", "PHP", "SEK", "SGD", "THB", "TRY",
  "ZAR",
]);

function textValue(value, label, maxLength, required = false) {
  if (value == null) value = "";
  if (typeof value !== "string") throw new Error(`${label} musí byť text.`);
  const normalized = value.trim();
  if (required && !normalized) throw new Error(`Vyplňte pole ${label}.`);
  if (normalized.length > maxLength) {
    throw new Error(`Pole ${label} môže mať najviac ${maxLength} znakov.`);
  }
  return normalized;
}

function dateValue(value, label, required = false) {
  const text = textValue(value, label, 10, required);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`Pole ${label} musí obsahovať platný dátum.`);
  }
  const epoch = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isSafeInteger(epoch) || new Date(epoch).toISOString().slice(0, 10) !== text) {
    throw new Error(`Pole ${label} musí obsahovať platný dátum.`);
  }
  return epoch;
}

function amountValue(value, label, {
  required = false,
  allowZero = true,
  decimalPlaces = 2,
} = {}) {
  if (value == null || value === "") {
    if (required) throw new Error(`Vyplňte pole ${label}.`);
    return null;
  }
  const normalized = typeof value === "string" ? value.trim().replace(",", ".") : value;
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0)) {
    throw new Error(`Pole ${label} musí obsahovať platnú sumu.`);
  }
  if (amount > 9_999_999_999_999.99) {
    throw new Error(`Suma v poli ${label} je príliš vysoká.`);
  }
  const precision = 10 ** decimalPlaces;
  return Math.round(amount * precision) / precision;
}

function normalizeItems(items) {
  if (items == null) return [];
  if (!Array.isArray(items) || items.length > 100) {
    throw new Error("Položky faktúry musia byť zoznam s najviac 100 položkami.");
  }
  return items.reduce((result, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Položka faktúry nemá platný formát.");
    }
    const name = textValue(item.name, "Názov položky", 512);
    const quantityText = item.quantity == null ? "" : String(item.quantity).trim();
    const priceText = item.price == null ? "" : String(item.price).trim();
    const vatText = item.vatRate == null ? "" : String(item.vatRate).trim();
    const unit = textValue(item.unit, "Jednotka", 32);
    if (!name && !quantityText && !priceText && !vatText && !unit) return result;
    if (!name) throw new Error("Každá vyplnená položka musí mať názov.");
    const quantity = amountValue(item.quantity, "Množstvo položky", {
      required: true,
      allowZero: false,
      decimalPlaces: 4,
    });
    const price = amountValue(item.price, "Jednotková cena", { required: true });
    const vatRate = amountValue(item.vatRate, "Sadzba DPH", { required: true, decimalPlaces: 4 });
    if (vatRate > 100) throw new Error("Sadzba DPH nemôže byť vyššia ako 100 %.");
    result.push({ name, quantity, unit, price, vatRate });
    return result;
  }, []);
}

function normalizeManualExpenseInput(body, {
  companyId,
  remoteId,
  company = {},
  now = Date.now(),
}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Údaje faktúry nemajú platný formát.");
  }
  const name = textValue(body.name, "Názov nákladu", 512, true);
  const supplierInvoiceNumber = textValue(
    body.supplierInvoiceNumber,
    "Číslo faktúry dodávateľa",
    128,
    true,
  );
  const currency = textValue(body.currency || "EUR", "Mena", 3, true).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Mena musí byť trojmiestny kód, napríklad EUR.");

  const state = textValue(body.state || "NOT_PAID", "Stav úhrady", 32, true);
  if (!EXPENSE_STATES.has(state)) {
    throw new Error("Stav úhrady musí byť NOT_PAID, PARTIALLY_PAID alebo PAID.");
  }
  const paymentMethod = textValue(body.paymentMethod, "Spôsob úhrady", 32);
  if (paymentMethod && !PAYMENT_METHODS.has(paymentMethod)) {
    throw new Error("Vyberte podporovaný spôsob úhrady.");
  }

  const supplier = body.supplier;
  if (!supplier || typeof supplier !== "object" || Array.isArray(supplier)) {
    throw new Error("Údaje dodávateľa nemajú platný formát.");
  }
  const manualSupplier = {
    name: textValue(supplier.name, "Názov dodávateľa", 255, true),
    ico: textValue(supplier.ico, "IČO dodávateľa", 32),
    dic: textValue(supplier.dic, "DIČ dodávateľa", 32),
    icDph: textValue(supplier.icDph, "IČ DPH dodávateľa", 32),
    address: textValue(supplier.address, "Adresa dodávateľa", 512),
    city: textValue(supplier.city, "Mesto dodávateľa", 255),
    postalCode: textValue(supplier.postalCode, "PSČ dodávateľa", 32),
    email: textValue(supplier.email, "E-mail dodávateľa", 320),
    iban: textValue(supplier.iban, "IBAN dodávateľa", 42),
  };
  const price = amountValue(body.price, "Suma", { required: true, allowZero: false });
  const vatAmount = amountValue(body.vatAmount, "DPH");
  const issueDate = dateValue(body.issueDate, "Dátum vystavenia", true);
  const dueDate = dateValue(body.dueDate, "Dátum splatnosti");
  const deliveryDate = dateValue(body.deliveryDate, "Dátum dodania");
  const receivedAt = dateValue(body.receivedAt, "Dátum prijatia") ?? Math.floor(now / 86_400_000) * 86_400_000;
  const paidAt = state === "PAID" ? dateValue(body.paidAt, "Dátum úhrady", true) : null;
  const description = textValue(body.description, "Popis", 5000);
  const variableSymbol = textValue(body.variableSymbol, "Variabilný symbol", 64);
  const categoryName = textValue(body.category, "Kategória", 255);
  const costCenterName = textValue(body.costCenter, "Nákladové stredisko", 255);
  const items = normalizeItems(body.items);
  const ownCompany = {
    title: String(company.name || ""),
    ico: String(company.ico || ""),
    dic: String(company.dic || ""),
    icDph: String(company.icDph || ""),
    address: String(company.address || ""),
    city: String(company.city || ""),
    postalCode: String(company.zip || ""),
    iban: String(company.iban || ""),
  };

  return {
    companyId: String(companyId),
    remoteId: String(remoteId),
    source: "MANUAL",
    state,
    name,
    expenseNumber: textValue(body.expenseNumber, "Číslo nákladu", 128),
    supplierInvoiceNumber,
    price,
    vatAmount,
    currency,
    issueDate,
    dueDate,
    deliveryDate,
    receivedAt,
    paidAt,
    approvalStatus: "",
    rawData: {
      _id: String(remoteId),
      localOnly: true,
      source: "MANUAL",
      type: "RECEIVED_INVOICE",
      state,
      name,
      expenseNumber: textValue(body.expenseNumber, "Číslo nákladu", 128),
      supplierInvoiceNumber,
      variableSymbol,
      price,
      vatAmount,
      currency,
      issueDate,
      dueDate,
      deliveryDate,
      receivedAt,
      paidAt,
      paymentMethod,
      company: ownCompany,
      manualSupplier,
      supplierContactId: textValue(body.supplierContactId, "Kontakt dodávateľa", 64),
      category: categoryName ? { title: categoryName } : null,
      costCenter: costCenterName ? { title: costCenterName } : null,
      description,
      items,
    },
    syncedAt: new Date(now).toISOString(),
  };
}

function normalizedSupplierKey(supplier) {
  if (!supplier || typeof supplier !== "object") return "";
  const ico = String(supplier.ico || "").replace(/\W/g, "").toUpperCase();
  if (ico) return `ico:${ico}`;
  const name = String(supplier.name || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  return name ? `name:${name}` : "";
}

function findDuplicateExpense(expenses, expense, excludeRemoteId = "") {
  const invoiceNumber = String(expense.supplierInvoiceNumber || "").trim().toUpperCase();
  const supplierKey = normalizedSupplierKey(expense.rawData?.manualSupplier);
  const supplierId = String(expense.rawData?.supplierId || expense.supplierId || "");
  if (!invoiceNumber || (!supplierKey && !supplierId)) return null;
  return expenses.find((existing) => {
    if (String(existing.remoteId) === String(excludeRemoteId)) return false;
    if (String(existing.supplierInvoiceNumber || "").trim().toUpperCase() !== invoiceNumber) return false;
    const existingSupplierId = String(
      existing.rawData?.supplierId || existing.supplierId || existing.supplier?.id || existing.supplier?._id || "",
    );
    if (supplierId && existingSupplierId && supplierId === existingSupplierId) return true;
    const supplier = existing.manualSupplier
      || existing.localSupplierOverride
      || existing.supplier;
    return normalizedSupplierKey(supplier) === supplierKey;
  }) || null;
}

function buildFakturujExpensePayload(expense, {
  fakturujCompanyId,
  supplierId,
}) {
  if (!expense || typeof expense !== "object" || Array.isArray(expense)) {
    throw new Error("Údaje faktúry nemajú platný formát.");
  }
  const name = textValue(expense.name, "Názov nákladu", 200, true);
  const currency = textValue(expense.currency, "Mena", 3, true).toUpperCase();
  if (!FACTURUJ_CURRENCIES.has(currency)) {
    throw new Error("Fakturuj.si nepodporuje zadanú menu.");
  }
  const payload = {
    name,
    companyId: textValue(String(fakturujCompanyId || ""), "Firma vo Fakturuj.si", 128, true),
    price: amountValue(expense.price, "Suma", { required: true, allowZero: false }),
    currency,
    state: expense.state,
    type: "RECEIVED_INVOICE",
  };
  if (!EXPENSE_STATES.has(payload.state)) {
    throw new Error("Stav úhrady musí byť NOT_PAID, PARTIALLY_PAID alebo PAID.");
  }
  if (supplierId) {
    payload.supplierId = textValue(String(supplierId), "Dodávateľ vo Fakturuj.si", 64, true);
  }

  const optionalTextFields = [
    ["description", "Popis", 1000],
    ["expenseNumber", "Číslo nákladu", 32],
    ["supplierInvoiceNumber", "Číslo faktúry dodávateľa", 64],
    ["variableSymbol", "Variabilný symbol", 64],
  ];
  for (const [field, label, maxLength] of optionalTextFields) {
    const value = textValue(expense[field], label, maxLength);
    if (value) payload[field] = value;
  }
  for (const field of ["issueDate", "deliveryDate", "dueDate", "receivedAt"]) {
    if (expense[field] != null) {
      if (!Number.isSafeInteger(expense[field]) || expense[field] < 0) {
        throw new Error(`Pole ${field} nemá platný dátum.`);
      }
      payload[field] = expense[field];
    }
  }
  if (expense.vatAmount != null) {
    payload.vatAmount = amountValue(expense.vatAmount, "DPH");
  }
  if (Array.isArray(expense.items) && expense.items.length) {
    payload.items = expense.items.map((item) => ({
      name: textValue(item.name, "Názov položky", 200, true),
      quantity: amountValue(item.quantity, "Množstvo položky", {
        required: true,
        allowZero: false,
        decimalPlaces: 4,
      }),
      price: amountValue(item.price, "Jednotková cena", { required: true, decimalPlaces: 4 }),
      ...(item.unit ? { unit: textValue(item.unit, "Jednotka", 20) } : {}),
      vatRate: amountValue(item.vatRate, "Sadzba DPH", { required: true, decimalPlaces: 4 }),
    }));
  }
  return payload;
}

module.exports = {
  buildFakturujExpensePayload,
  findDuplicateExpense,
  normalizeManualExpenseInput,
};
