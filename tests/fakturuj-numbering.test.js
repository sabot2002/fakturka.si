const assert = require("node:assert/strict");
const test = require("node:test");
const { createNumberingSequence } = require("../documentNumbering");
const {
  assertDocumentNumberMatchesRemoteNext,
  getRemoteNextDocumentNumber,
} = require("../fakturujNumbering");

const apiConfig = {
  url: "https://api.fakturuj.si/api/v2/",
  key: "test-key",
  fakturujCompanyId: "remote-company",
};

function response(data, totalCount = data.length) {
  return { data: { success: true, data, totalCount } };
}

test("derives next remote sequence from all clients and all pages", async () => {
  const requests = [];
  const next = await getRemoteNextDocumentNumber(
    "CP",
    apiConfig,
    createNumberingSequence("CP", "2026-12-28", {
      numbering_cp: { prefix: "CP", format: "YYCCC" },
    }),
    async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("/numbering-series")) {
        return response([{
          _id: "quotation-series",
          documentType: "quotation-index",
          isDefault: true,
          numberPrefix: "CP",
          documentNumberFormat: "YEAR_INDEX",
        }]);
      }
      if (url.endsWith("/clients")) {
        return options.params.offset === 0
          ? response([{ _id: "client-1" }], 2)
          : response([{ _id: "client-2" }], 2);
      }
      assert.equal(url.endsWith("/quotations"), true);
      assert.equal(options.params.limit, 100);
      if (options.params.clientId === "client-1") {
        return options.params.offset === 0
          ? response([{ quotationNumber: "CP26001" }], 2)
          : response([{ quotationNumber: "CP26002" }], 2);
      }
      return response([{ quotationNumber: "CP26003" }]);
    },
  );

  assert.deepEqual(next, {
    lastNumber: "CP26003",
    nextNumber: "CP26004",
    lastIndex: 3,
    matchedCount: 3,
  });
  assert.equal(requests.some(({ url }) => url.endsWith("/quotations")), true);
});

test("starts an empty annual Fakturuj series at the first number for that year", async () => {
  const next = await getRemoteNextDocumentNumber(
    "PP",
    apiConfig,
    createNumberingSequence("PP", "2026-12-28", {
      numbering_pp: { prefix: "PP", format: "YYCCC" },
    }),
    async (url) => {
      if (url.endsWith("/numbering-series")) {
        return response([{
          documentType: "invoice-index",
          isDefault: true,
          numberPrefix: "PP",
          documentNumberFormat: "CUSTOM",
          customNumberPattern: "YYCCC",
        }]);
      }
      if (url.endsWith("/clients")) return response([{ _id: "client-1" }]);
      return response([{ invoiceNumber: "PP25012" }]);
    },
  );

  assert.deepEqual(next, {
    lastNumber: null,
    nextNumber: "PP26001",
    lastIndex: 0,
    matchedCount: 0,
  });
});

test("starts an empty annual advance-invoice series at the first number for that year", async () => {
  const next = await getRemoteNextDocumentNumber(
    "ZP",
    apiConfig,
    createNumberingSequence("ZP", "2026-12-28", {
      numbering_zp: { prefix: "ZP", format: "YYCCC" },
    }),
    async (url) => {
      if (url.endsWith("/numbering-series")) {
        return response([{
          documentType: "advance-invoice-index",
          isDefault: true,
          numberPrefix: "ZP",
          documentNumberFormat: "CUSTOM",
          customNumberPattern: "YYCCC",
        }]);
      }
      if (url.endsWith("/clients")) return response([{ _id: "client-1" }]);
      assert.equal(url.endsWith("/advance-invoices"), true);
      return response([]);
    },
  );

  assert.deepEqual(next, {
    lastNumber: null,
    nextNumber: "ZP26001",
    lastIndex: 0,
    matchedCount: 0,
  });
});

test("derives the next credit-note number across invoices and their paged credit notes", async () => {
  const requests = [];
  const next = await getRemoteNextDocumentNumber(
    "DP",
    apiConfig,
    createNumberingSequence("DP", "2026-12-28", {
      numbering_dp: { prefix: "DP", format: "YYCCC" },
    }),
    async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("/numbering-series")) {
        return response([{
          documentType: "credit-note-index",
          isDefault: true,
          numberPrefix: "DP",
          documentNumberFormat: "CUSTOM",
          customNumberPattern: "YYCCC",
        }]);
      }
      if (url.endsWith("/clients")) {
        return response([{ _id: "client-1" }, { _id: "client-2" }]);
      }
      if (url.endsWith("/invoices")) {
        return response([{ _id: `invoice-${options.params.clientId}` }]);
      }
      assert.equal(url.endsWith("/credit-notes"), true);
      assert.equal(options.params.companyId, "remote-company");
      assert.ok(options.params.clientId);
      assert.ok(options.params.invoiceId);
      if (options.params.clientId === "client-1") {
        return options.params.offset === 0
          ? response([{ creditNoteNumber: "DP26001" }], 2)
          : response([{ creditNoteNumber: "DP26002" }], 2);
      }
      return options.params.offset === 0
        ? response([{ creditNoteNumber: "DP26003" }])
        : response([]);
    },
  );

  assert.deepEqual(next, {
    lastNumber: "DP26003",
    nextNumber: "DP26004",
    lastIndex: 3,
    matchedCount: 3,
  });
  assert.equal(requests.filter(({ url }) => url.endsWith("/credit-notes")).length, 3);
});

test("refuses to guess when a non-annual Fakturuj series has no matching documents", async () => {
  await assert.rejects(
    getRemoteNextDocumentNumber(
      "PP",
      apiConfig,
      createNumberingSequence("PP", "2026-12-28", {
        numbering_pp: { prefix: "PP", format: "CCC" },
      }),
      async (url) => {
        if (url.endsWith("/numbering-series")) {
          return response([{
            documentType: "invoice-index",
            isDefault: true,
            numberPrefix: "PP",
            documentNumberFormat: "CUSTOM",
            customNumberPattern: "CCC",
          }]);
        }
        if (url.endsWith("/clients")) return response([{ _id: "client-1" }]);
        return response([]);
      },
    ),
    /Nasledujúce číslo nemožno bezpečne určiť/,
  );
});

test("refuses ambiguous default remote numbering series", async () => {
  await assert.rejects(
    getRemoteNextDocumentNumber(
      "CP",
      apiConfig,
      createNumberingSequence("CP", "2026-12-28", {
        numbering_cp: { prefix: "CP", format: "YYCCC" },
      }),
      async () => response([
        { documentType: "quotation-index", isDefault: true },
        { documentType: "quotation-index", isDefault: true },
      ]),
    ),
    /Predvolený číselný rad vo Fakturuj.si nemožno jednoznačne určiť/,
  );
});

test("blocks a local document when its number skips or duplicates the remote next number", () => {
  const remoteSequence = {
    lastNumber: "CP26002",
    nextNumber: "CP26003",
  };
  assert.equal(assertDocumentNumberMatchesRemoteNext("CP", "CP26003", remoteSequence), true);
  assert.throws(
    () => assertDocumentNumberMatchesRemoteNext("CP", "CP26004", remoteSequence),
    (error) => error.statusCode === 409
      && /nasleduje CP26003/.test(error.message)
      && /lokálny doklad má číslo CP26004/.test(error.message),
  );
});
