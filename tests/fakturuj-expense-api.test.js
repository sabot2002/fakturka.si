const assert = require("node:assert/strict");
const test = require("node:test");
const {
  attachExpenseReceipt,
  createExpense,
  deleteExpense,
  fetchExpenseDetail,
  fetchExpenseSuppliers,
  patchExpense,
  patchExpenseState,
} = require("../fakturujExpenseApi");

const apiConfig = {
  url: "https://api.example.test/api/v2/",
  key: "server-secret",
  fakturujCompanyId: "remote-company",
};

test("fetches a documented expense detail without exposing the API key", async () => {
  let call;
  const detail = { _id: "0123456789abcdef01234567", name: "Invoice" };
  const result = await fetchExpenseDetail({
    apiConfig,
    expenseId: detail._id,
    request: async (...args) => {
      call = args;
      return { data: { success: true, data: detail } };
    },
  });

  test("creates a Fakturuj expense with the documented endpoint and validates its ID", async () => {
    let call;
    const result = await createExpense({
      apiConfig,
      payload: { name: "Manuálna faktúra", companyId: "remote-company", price: 120, currency: "EUR" },
      request: async (...args) => {
        call = args;
        return { data: { success: true, id: "0123456789abcdef01234567", number: "EXP-1" } };
      },
    });

    assert.deepEqual(result, { id: "0123456789abcdef01234567", number: "EXP-1" });
    assert.equal(call[0], `${apiConfig.url.slice(0, -1)}/expenses`);
    assert.deepEqual(call[1], {
      name: "Manuálna faktúra",
      companyId: "remote-company",
      price: 120,
      currency: "EUR",
    });
    assert.equal(call[2].headers.Authorization, `Bearer ${apiConfig.key}`);
    await assert.rejects(
      createExpense({
        apiConfig,
        payload: {},
        request: async () => ({ data: { success: true, id: "invalid" } }),
      }),
      (error) => error.remoteOutcomeUnknown === true,
    );
  });

  test("uploads an expense receipt using the documented multipart field", async () => {
    let call;
    const expenseId = "0123456789abcdef01234567";
    const result = await attachExpenseReceipt({
      apiConfig,
      expenseId,
      buffer: Buffer.from("%PDF-test"),
      filename: "faktura.pdf",
      contentType: "application/pdf",
      request: async (...args) => {
        call = args;
        return { data: { success: true, expenseId, fileId: "file-id" } };
      },
    });

    assert.equal(result.fileId, "file-id");
    assert.equal(call[0], `${apiConfig.url.slice(0, -1)}/expenses/${expenseId}/receipt`);
    const parts = [];
    for await (const [name, value] of call[1].entries()) parts.push({ name, value });
    assert.equal(parts.length, 1);
    assert.equal(parts[0].name, "receipt");
    assert.equal(parts[0].value.name, "faktura.pdf");
    assert.equal(call[2].headers.Authorization, `Bearer ${apiConfig.key}`);
  });

  assert.equal(result, detail);
  assert.equal(call[0], `${apiConfig.url.slice(0, -1)}/expenses/${detail._id}`);
  assert.equal(call[1].headers.Authorization, `Bearer ${apiConfig.key}`);
});

test("lists only suppliers associated with the configured Fakturuj company", async () => {
  const calls = [];
  const suppliers = await fetchExpenseSuppliers({
    apiConfig,
    request: async (url, options) => {
      calls.push({ url, options });
      return {
        data: {
          success: true,
          totalCount: 2,
          data: calls.length === 1
            ? [{
              _id: "0123456789abcdef01234567",
              companyName: "Dodávateľ",
              ico: "12345678",
              dic: "2020304050",
              clientType: "SUPPLIER",
            }]
            : [{ _id: "abcdef0123456789abcdef01", companyName: "Odberateľ", clientType: "CLIENT" }],
        },
      };
    },
  });

  assert.deepEqual(suppliers, [{
    id: "0123456789abcdef01234567",
    name: "Dodávateľ",
    ico: "12345678",
    dic: "2020304050",
  }]);
  assert.equal(calls[0].options.params.companyId, "remote-company");
  assert.equal(calls[1].options.params.offset, 1);
});

test("PATCH accepts documented fields but cannot change the expense company", async () => {
  let call;
  const result = await patchExpense({
    apiConfig,
    expenseId: "0123456789abcdef01234567",
    changes: { supplierId: "abcdef0123456789abcdef01", name: "Corrected name" },
    request: async (...args) => {
      call = args;
      return { data: { success: true, data: { name: "Corrected name" } } };
    },
  });

  assert.equal(result.name, "Corrected name");
  assert.deepEqual(call[1], { supplierId: "abcdef0123456789abcdef01", name: "Corrected name" });
  await assert.rejects(
    patchExpense({
      apiConfig,
      expenseId: "0123456789abcdef01234567",
      changes: { companyId: "other-company" },
    }),
    /nepodporuje úpravu polí: companyId/i,
  );
});

test("expense state changes use the documented state endpoint and preserve paid date", async () => {
  const calls = [];
  const expenseId = "0123456789abcdef01234567";
  const paidAt = 1750636800000;
  const request = async (...args) => {
    calls.push(args);
    return { data: { success: true, id: expenseId, state: args[1].state } };
  };
  const result = await patchExpenseState({ apiConfig, expenseId, state: "PAID", paidAt, request });
  await patchExpenseState({ apiConfig, expenseId, state: "NOT_PAID", request });
  const partialResult = await patchExpenseState({
    apiConfig,
    expenseId,
    state: "PARTIALLY_PAID",
    request,
  });

  assert.equal(result.state, "PAID");
  assert.equal(partialResult.state, "PARTIALLY_PAID");
  assert.equal(calls[0][0], `${apiConfig.url.slice(0, -1)}/expenses/state`);
  assert.deepEqual(calls[0][1], { expenseId, state: "PAID", paidAt });
  assert.deepEqual(calls[1][1], { expenseId, state: "NOT_PAID" });
  assert.deepEqual(calls[2][1], { expenseId, state: "PARTIALLY_PAID" });
  await assert.rejects(
    patchExpenseState({
      apiConfig,
      expenseId,
      state: "PAID",
      paidAt: "not-a-date",
    }),
    /Dátum úhrady nemá platný formát/,
  );
  await assert.rejects(
    patchExpenseState({ apiConfig, expenseId, state: "CREATED", request }),
    /NOT_PAID, PARTIALLY_PAID alebo PAID/i,
  );
});

test("surfaces Fakturuj validation errors and confirms remote deletion", async () => {
  await assert.rejects(
    patchExpense({
      apiConfig,
      expenseId: "0123456789abcdef01234567",
      changes: { name: "Corrected" },
      request: async () => {
        const error = new Error("Bad request");
        error.response = {
          status: 400,
          data: [{ fields: [{ message: "Neplatné číslo faktúry." }] }],
        };
        throw error;
      },
    }),
    (error) => error.status === 400 && /Neplatné číslo faktúry/.test(error.message),
  );

  let call;
  await deleteExpense({
    apiConfig,
    expenseId: "0123456789abcdef01234567",
    request: async (...args) => {
      call = args;
      return { data: { success: true } };
    },
  });
  assert.equal(call[0], `${apiConfig.url.slice(0, -1)}/expenses/0123456789abcdef01234567`);
});
