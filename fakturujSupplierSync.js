const axios = require("axios");
const crypto = require("node:crypto");

function validateApiConfig(apiConfig) {
  if (!apiConfig?.url || !apiConfig?.key || !apiConfig?.fakturujCompanyId) {
    throw new Error("Pre firmu nie je nakonfigurované API Fakturuj.si.");
  }
}

function normalizeSupplier(client) {
  const id = String(client._id || "");
  const name = String(client.companyName || "").trim();
  if (!/^[a-f0-9]{24}$/i.test(id) || !name) {
    throw new Error("Fakturuj.si vrátilo dodávateľa bez platného ID alebo názvu.");
  }

  const phone = client.phoneNumber && typeof client.phoneNumber === "object"
    ? `${client.phoneNumber.prefix ? `+${client.phoneNumber.prefix}` : ""}${client.phoneNumber.value || ""}`
    : "";
  const country = client.countryObject && typeof client.countryObject === "object"
    ? client.countryObject.name || client.countryObject.countryCode
    : "";

  return {
    id,
    name,
    ico: String(client.ico || ""),
    dic: String(client.dic || ""),
    icDph: String(client.icDph || ""),
    address: String(client.street || ""),
    city: String(client.city || ""),
    zip: String(client.postalCode || ""),
    country: String(country || ""),
    email: String(client.email || ""),
    phone,
    iban: String(client.iban || ""),
    swift: String(client.swift || ""),
    defaultNote: String(client.note || ""),
  };
}

async function fetchFakturujSupplierContacts({
  apiConfig,
  request = (...args) => axios.get(...args),
}) {
  validateApiConfig(apiConfig);
  const baseUrl = apiConfig.url.replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${apiConfig.key}` };
  const suppliers = [];
  let offset = 0;
  let totalCount = null;

  do {
    const response = await request(`${baseUrl}/clients`, {
      headers,
      params: {
        companyId: apiConfig.fakturujCompanyId,
        limit: 100,
        offset,
      },
      timeout: 30000,
    });
    const payload = response.data;
    if (payload?.success !== true || !Array.isArray(payload.data)
      || !Number.isInteger(payload.totalCount) || payload.totalCount < 0) {
      throw new Error("Zoznam dodávateľov z Fakturuj.si nemá očakávaný formát.");
    }
    if (payload.data.some((client) => !client || typeof client !== "object" || Array.isArray(client))) {
      throw new Error("Zoznam dodávateľov obsahuje neplatný záznam.");
    }

    for (const client of payload.data) {
      if (client.clientType === "SUPPLIER") suppliers.push(normalizeSupplier(client));
    }
    totalCount = payload.totalCount;
    if (payload.data.length === 0) break;
    offset += payload.data.length;
  } while (offset < totalCount);

  return suppliers;
}

function normalizeIdentity(value) {
  return String(value || "").trim().toLocaleUpperCase("sk-SK");
}

function canBelongToCompany(client, companyId) {
  const allowedCompanies = Array.isArray(client.allowedCompanies)
    ? client.allowedCompanies.map(String)
    : [];
  return allowedCompanies.length === 0 || allowedCompanies.includes(String(companyId));
}

function isSupplier(client) {
  return Array.isArray(client.roles) && client.roles.includes("supplier");
}

function findSupplierMatch(clients, supplier, companyId) {
  const exactMatches = clients.filter((client) =>
    isSupplier(client)
    && String(client.fakturujIds?.[companyId]?.supplier || "") === supplier.id,
  );
  if (exactMatches.length > 1) {
    throw new Error(`Dodávateľ ${supplier.name} je v kontaktoch priradený viackrát.`);
  }
  if (exactMatches.length === 1) return exactMatches[0];

  const sameCompanySuppliers = clients.filter((client) =>
    isSupplier(client) && canBelongToCompany(client, companyId),
  );
  const identityMatches = sameCompanySuppliers.filter((client) => {
    const remoteIco = normalizeIdentity(supplier.ico);
    const remoteDic = normalizeIdentity(supplier.dic);
    const localIco = normalizeIdentity(client.ico);
    const localDic = normalizeIdentity(client.dic);
    const hasConflict = (remoteIco && localIco && remoteIco !== localIco)
      || (remoteDic && localDic && remoteDic !== localDic);
    if (hasConflict) return false;
    return (remoteIco && localIco === remoteIco)
      || (remoteDic && localDic === remoteDic);
  });
  if (identityMatches.length > 1) {
    throw new Error(`Dodávateľa ${supplier.name} nemožno jednoznačne priradiť k existujúcemu kontaktu.`);
  }
  if (identityMatches.length === 1) return identityMatches[0];

  if (!supplier.ico && !supplier.dic) {
    const sameNameMatches = sameCompanySuppliers.filter((client) =>
      !client.ico && !client.dic
      && normalizeIdentity(client.name) === normalizeIdentity(supplier.name),
    );
    if (sameNameMatches.length > 1) {
      throw new Error(`Dodávateľa ${supplier.name} nemožno jednoznačne priradiť k existujúcemu kontaktu.`);
    }
    if (sameNameMatches.length === 1) return sameNameMatches[0];
  }
  return null;
}

function mergeSupplierContact(client, supplier, companyId) {
  const updated = { ...client };
  const sourceFields = [
    "name", "ico", "dic", "icDph", "address", "city", "zip",
    "country", "email", "phone", "iban", "swift", "defaultNote",
  ];
  let changed = false;
  for (const field of sourceFields) {
    if (!String(updated[field] || "").trim() && supplier[field]) {
      updated[field] = supplier[field];
      changed = true;
    }
  }

  const roles = Array.isArray(updated.roles) ? [...updated.roles] : [];
  if (!roles.includes("supplier")) {
    updated.roles = [...roles, "supplier"];
    changed = true;
  }

  const currentCompanyIds = updated.fakturujIds?.[companyId] || {};
  if (currentCompanyIds.supplier && String(currentCompanyIds.supplier) !== supplier.id) {
    throw new Error(`Kontakt ${updated.name || supplier.name} už má v tejto firme priradeného iného dodávateľa.`);
  }
  if (String(currentCompanyIds.supplier || "") !== supplier.id) {
    updated.fakturujIds = {
      ...(updated.fakturujIds || {}),
      [companyId]: { ...currentCompanyIds, supplier: supplier.id },
    };
    changed = true;
  }
  return { updated, changed };
}

function findRemoteSupplierForContact(suppliers, contact) {
  const contactIco = normalizeIdentity(contact.ico);
  const contactDic = normalizeIdentity(contact.dic);
  const contactName = normalizeIdentity(contact.name);
  const matches = suppliers.filter((supplier) => {
    const supplierIco = normalizeIdentity(supplier.ico);
    const supplierDic = normalizeIdentity(supplier.dic);
    if ((contactIco && supplierIco && contactIco !== supplierIco)
      || (contactDic && supplierDic && contactDic !== supplierDic)) return false;
    if (contactIco || contactDic) {
      return (contactIco && supplierIco === contactIco)
        || (contactDic && supplierDic === contactDic);
    }
    return !supplierIco && !supplierDic
      && contactName && normalizeIdentity(supplier.name) === contactName;
  });
  if (matches.length > 1) {
    throw new Error(`Dodávateľa ${contact.name} nemožno jednoznačne priradiť vo Fakturuj.si.`);
  }
  return matches[0] || null;
}

function buildSupplierCreatePayload(apiConfig, contact) {
  const payload = {
    companyId: apiConfig.fakturujCompanyId,
    companyName: String(contact.name || "").trim(),
    clientType: "SUPPLIER",
    countryObject: { countryCode: "SK", name: "Slovensko" },
  };
  for (const [local, remote] of [
    ["ico", "ico"],
    ["dic", "dic"],
    ["icDph", "icDph"],
    ["email", "email"],
    ["address", "street"],
    ["city", "city"],
    ["zip", "postalCode"],
    ["iban", "iban"],
    ["swift", "swift"],
    ["defaultNote", "note"],
  ]) {
    if (String(contact[local] || "").trim()) payload[remote] = String(contact[local]).trim();
  }
  if (contact.phone) {
    const digits = String(contact.phone).replace(/\D/g, "");
    if (digits) {
      payload.phoneNumber = {
        prefix: digits.length > 9 ? digits.slice(0, -9) : "421",
        value: digits.length > 9 ? digits.slice(-9) : digits,
      };
    }
  }
  return payload;
}

async function ensureFakturujSupplierContact({
  apiConfig,
  companyId,
  contact,
  getClients,
  saveClient,
  getRequest = (...args) => axios.get(...args),
  request = (...args) => axios.post(...args),
}) {
  validateApiConfig(apiConfig);
  const normalizedCompanyId = String(companyId || "").trim();
  if (!normalizedCompanyId || !contact || !isSupplier(contact) || !canBelongToCompany(contact, normalizedCompanyId)) {
    throw new Error("Vybraný kontakt nie je dostupným dodávateľom tejto firmy.");
  }
  if (typeof getClients !== "function" || typeof saveClient !== "function") {
    throw new Error("Priradenie dodávateľa nemá nakonfigurované lokálne úložisko.");
  }

  const localClients = await getClients();
  if (!Array.isArray(localClients)) throw new Error("Lokálny zoznam kontaktov nemá očakávaný formát.");
  const current = localClients.find((client) => String(client.id) === String(contact.id));
  if (!current || !isSupplier(current) || !canBelongToCompany(current, normalizedCompanyId)) {
    throw new Error("Vybraný dodávateľ sa nenašiel alebo k nemu nemáte prístup.");
  }

  const suppliers = await fetchFakturujSupplierContacts({ apiConfig, request: getRequest });
  const linkedId = String(current.fakturujIds?.[normalizedCompanyId]?.supplier || "");
  if (linkedId) {
    const linkedSupplier = suppliers.find((supplier) => supplier.id === linkedId);
    if (!linkedSupplier) {
      throw new Error(`Dodávateľ ${current.name} má neplatné priradenie vo Fakturuj.si. Synchronizujte kontakty.`);
    }
    return { contact: current, supplier: linkedSupplier };
  }

  let supplier = findRemoteSupplierForContact(suppliers, current);
  if (!supplier) {
    const response = await request(
      `${apiConfig.url.replace(/\/+$/, "")}/clients`,
      buildSupplierCreatePayload(apiConfig, current),
      {
        headers: { Authorization: `Bearer ${apiConfig.key}` },
        timeout: 30000,
      },
    );
    const id = String(response.data?.id || "");
    if (response.data?.success !== true || !/^[a-f0-9]{24}$/i.test(id)) {
      throw new Error("Fakturuj.si nevytvoril dodávateľa alebo vrátil neplatné ID.");
    }
    supplier = {
      id,
      name: current.name,
      ico: String(current.ico || ""),
      dic: String(current.dic || ""),
    };
  }

  const { updated } = mergeSupplierContact(current, supplier, normalizedCompanyId);
  await saveClient(updated);
  return { contact: updated, supplier };
}

async function syncFakturujSupplierContacts({
  apiConfig,
  companyId,
  getClients,
  saveClient,
  request,
  createId = () => crypto.randomUUID(),
}) {
  const normalizedCompanyId = String(companyId || "").trim();
  if (!normalizedCompanyId) throw new Error("Vyberte firmu pre synchronizáciu kontaktov.");
  if (typeof getClients !== "function" || typeof saveClient !== "function") {
    throw new Error("Synchronizácia kontaktov nemá nakonfigurované lokálne úložisko.");
  }

  const remoteSuppliers = await fetchFakturujSupplierContacts({ apiConfig, request });
  const localClients = await getClients();
  if (!Array.isArray(localClients)) {
    throw new Error("Lokálny zoznam kontaktov nemá očakávaný formát.");
  }

  let imported = 0;
  let linked = 0;
  for (const supplier of remoteSuppliers) {
    const existing = findSupplierMatch(localClients, supplier, normalizedCompanyId);
    if (!existing) {
      const id = String(createId());
      if (!id || localClients.some((client) => String(client.id) === id)) {
        throw new Error("Nepodarilo sa vytvoriť jedinečné ID pre nový kontakt.");
      }
      const contact = {
        ...supplier,
        id,
        roles: ["supplier"],
        allowedCompanies: [normalizedCompanyId],
        fakturujIds: {
          [normalizedCompanyId]: { supplier: supplier.id },
        },
      };
      await saveClient(contact);
      localClients.push(contact);
      imported++;
      continue;
    }

    const { updated, changed } = mergeSupplierContact(existing, supplier, normalizedCompanyId);
    if (changed) {
      await saveClient(updated);
      const index = localClients.indexOf(existing);
      localClients[index] = updated;
      linked++;
    }
  }

  return { imported, linked, total: remoteSuppliers.length };
}

module.exports = {
  ensureFakturujSupplierContact,
  fetchFakturujSupplierContacts,
  syncFakturujSupplierContacts,
};
