const assert = require("node:assert/strict");
const test = require("node:test");
const {
  ensureFakturujSupplierContact,
  syncFakturujSupplierContacts,
} = require("../fakturujSupplierSync");

const apiConfig = {
  url: "https://api.example.test/api/v2/",
  key: "server-secret",
  fakturujCompanyId: "remote-company",
};

test("imports and links only suppliers for the configured company without overwriting contact data", async () => {
  const calls = [];
  const existing = {
    id: "local-existing",
    name: "Lokálny názov dodávateľa",
    ico: "12345678",
    email: "local@example.test",
    internalNote: "Interná poznámka",
    roles: ["supplier"],
    allowedCompanies: ["firm-1"],
    fakturujIds: { "firm-2": { supplier: "other-remote-id" } },
  };
  const otherCompanyContact = {
    id: "local-other-company",
    name: "Iný dodávateľ",
    ico: "87654321",
    roles: ["supplier"],
    allowedCompanies: ["firm-2"],
  };
  const localClients = [existing, otherCompanyContact];
  const saved = [];
  let nextId = 0;
  const result = await syncFakturujSupplierContacts({
    apiConfig,
    companyId: "firm-1",
    getClients: async () => localClients,
    saveClient: async (client) => {
      saved.push(client);
    },
    createId: () => `local-new-${++nextId}`,
    request: async (url, options) => {
      calls.push({ url, options });
      const data = calls.length === 1
        ? [
          {
            _id: "0123456789abcdef01234567",
            companyName: "Vzdialený názov",
            clientType: "SUPPLIER",
            ico: "12345678",
            email: "remote@example.test",
            street: "Hlavná 1",
            countryObject: { countryCode: "SK", name: "Slovensko" },
            phoneNumber: { prefix: "421", value: "900123456" },
          },
          {
            _id: "abcdef0123456789abcdef01",
            companyName: "Odberateľ",
            clientType: "CLIENT",
          },
        ]
        : [
          {
            _id: "23456789abcdef0123456789",
            companyName: "Nový dodávateľ",
            clientType: "SUPPLIER",
            dic: "2023456789",
            iban: "SK001234",
          },
          {
            _id: "34567890abcdef0123456789",
            companyName: "Iný dodávateľ",
            clientType: "SUPPLIER",
            ico: "87654321",
          },
        ];
      return {
        data: {
          success: true,
          totalCount: 4,
          data,
        },
      };
    },
  });

  assert.deepEqual(result, { imported: 2, linked: 1, total: 3 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${apiConfig.key}`);
  assert.equal(calls[0].options.params.companyId, apiConfig.fakturujCompanyId);
  assert.equal(calls[0].options.params.limit, 100);
  assert.equal(calls[1].options.params.offset, 2);
  const linked = localClients.find((client) => client.id === "local-existing");
  assert.equal(linked.name, "Lokálny názov dodávateľa");
  assert.equal(linked.email, "local@example.test");
  assert.equal(linked.address, "Hlavná 1");
  assert.equal(linked.phone, "+421900123456");
  assert.equal(linked.internalNote, "Interná poznámka");
  assert.equal(linked.fakturujIds["firm-1"].supplier, "0123456789abcdef01234567");

  const imported = localClients.find((client) => client.id === "local-new-1");
  assert.equal(imported.name, "Nový dodávateľ");
  assert.equal(imported.dic, "2023456789");
  assert.equal(imported.iban, "SK001234");
  assert.deepEqual(imported.roles, ["supplier"]);
  assert.deepEqual(imported.allowedCompanies, ["firm-1"]);
  assert.equal(imported.fakturujIds["firm-1"].supplier, "23456789abcdef0123456789");
  assert.equal(otherCompanyContact.fakturujIds?.["firm-1"], undefined);
  const companySpecificContact = localClients.find((client) => client.id === "local-new-2");
  assert.equal(companySpecificContact.name, "Iný dodávateľ");
  assert.deepEqual(companySpecificContact.allowedCompanies, ["firm-1"]);
});

test("repeated supplier synchronization is idempotent", async () => {
  const localClients = [];
  const remoteSupplier = {
    _id: "0123456789abcdef01234567",
    companyName: "Dodávateľ",
    clientType: "SUPPLIER",
    ico: "12345678",
  };
  const dependencies = {
    apiConfig,
    companyId: "firm-1",
    getClients: async () => localClients,
    saveClient: async () => {},
    createId: () => "local-contact",
    request: async () => ({
      data: { success: true, totalCount: 1, data: [remoteSupplier] },
    }),
  };

  assert.deepEqual(await syncFakturujSupplierContacts(dependencies), {
    imported: 1,
    linked: 0,
    total: 1,
  });
  assert.deepEqual(await syncFakturujSupplierContacts(dependencies), {
    imported: 0,
    linked: 0,
    total: 1,
  });
  assert.equal(localClients.length, 1);
});

test("rejects malformed remote supplier pages instead of silently skipping them", async () => {
  await assert.rejects(
    syncFakturujSupplierContacts({
      apiConfig,
      companyId: "firm-1",
      getClients: async () => [],
      saveClient: async () => {},
      request: async () => ({
        data: {
          success: true,
          totalCount: 1,
          data: [{ _id: "invalid", companyName: "Dodávateľ", clientType: "SUPPLIER" }],
        },
      }),
    }),
    /bez platného ID alebo názvu/,
  );
});

test("creates and links a selected local supplier before sending an expense", async () => {
  const contact = {
    id: "local-supplier",
    name: "Dodávateľ, s. r. o.",
    ico: "12345678",
    dic: "2020304050",
    roles: ["supplier"],
    allowedCompanies: ["firm-1"],
  };
  const saved = [];
  const postCalls = [];
  const result = await ensureFakturujSupplierContact({
    apiConfig,
    companyId: "firm-1",
    contact,
    getClients: async () => [contact],
    saveClient: async (client) => saved.push(client),
    getRequest: async () => ({
      data: { success: true, totalCount: 0, data: [] },
    }),
    request: async (...args) => {
      postCalls.push(args);
      return { data: { success: true, id: "0123456789abcdef01234567" } };
    },
  });

  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0][0], "https://api.example.test/api/v2/clients");
  assert.equal(postCalls[0][1].companyId, "remote-company");
  assert.equal(postCalls[0][1].clientType, "SUPPLIER");
  assert.equal(postCalls[0][1].companyName, contact.name);
  assert.equal(result.supplier.id, "0123456789abcdef01234567");
  assert.equal(saved[0].fakturujIds["firm-1"].supplier, result.supplier.id);
});

test("matches a selected supplier by identity before creating a remote duplicate", async () => {
  const contact = {
    id: "local-supplier",
    name: "Dodávateľ",
    ico: "12345678",
    roles: ["supplier"],
    allowedCompanies: ["firm-1"],
  };
  const saved = [];
  const result = await ensureFakturujSupplierContact({
    apiConfig,
    companyId: "firm-1",
    contact,
    getClients: async () => [contact],
    saveClient: async (client) => saved.push(client),
    getRequest: async () => ({
      data: {
        success: true,
        totalCount: 1,
        data: [{
          _id: "abcdef0123456789abcdef01",
          companyName: "Dodávateľ",
          clientType: "SUPPLIER",
          ico: "12345678",
        }],
      },
    }),
    request: async () => {
      throw new Error("A duplicate remote supplier must not be created.");
    },
  });

  assert.equal(result.supplier.id, "abcdef0123456789abcdef01");
  assert.equal(saved[0].fakturujIds["firm-1"].supplier, result.supplier.id);
});
