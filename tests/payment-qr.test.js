const assert = require("node:assert/strict");
const test = require("node:test");
const { generatePaymentQr } = require("../paymentQr");

test("generates a Slovak payment QR with the correct invoice details", async () => {
  const { payload, dataUrl } = await generatePaymentQr({
    amount: 180,
    beneficiaryName: "VERTIS s. r. o.",
    iban: "SK89 8330 0000 0021 0345 9884",
    variableSymbol: "26001",
    constantSymbol: "0008",
    paymentDueDate: "2026-12-18",
    paymentNote: "Faktúra PP26001",
  });
  const { decode } = await import("bysquare/pay");
  const decoded = decode(payload).payments[0];

  assert.match(dataUrl, /^data:image\/png;base64,/);
  const png = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  assert.equal(png.readUInt32BE(16), 600);
  assert.equal(png.readUInt32BE(20), 600);
  assert.equal(decoded.amount, 180);
  assert.equal(decoded.beneficiary.name, "VERTIS s. r. o.");
  assert.equal(decoded.bankAccounts[0].iban, "SK8983300000002103459884");
  assert.equal(decoded.variableSymbol, "26001");
  assert.equal(decoded.constantSymbol, "0008");
  assert.equal(decoded.paymentDueDate, "20261218");
});

test("rejects amounts that exceed PAY by square symbol limits", async () => {
  await assert.rejects(
    generatePaymentQr({
      amount: 180,
      beneficiaryName: "VERTIS s. r. o.",
      iban: "SK8983300000002103459884",
      variableSymbol: "12345678901",
    }),
    /Variabilný symbol prekračuje/,
  );
});
