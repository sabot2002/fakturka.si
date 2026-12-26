const QRCode = require("qrcode");

function paymentSymbol(value, maxLength, label) {
  const symbol = String(value || "").replace(/\D/g, "");
  if (symbol.length > maxLength) {
    throw new Error(`${label} prekračuje povolenú dĺžku pre PAY by square.`);
  }
  return symbol;
}

async function generatePaymentQr({
  amount,
  beneficiaryName,
  iban,
  variableSymbol,
  constantSymbol,
  specificSymbol,
  paymentDueDate,
  paymentNote,
}) {
  const normalizedIban = String(iban || "").replace(/[\s-]/g, "").toUpperCase();
  const numericAmount = Number(amount);
  if (!normalizedIban || !Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new Error("Na vytvorenie QR platby treba platný IBAN a kladnú sumu.");
  }

  const dueDate = paymentDueDate
    ? String(paymentDueDate).replace(/-/g, "")
    : undefined;
  const { encode, CurrencyCode, PaymentOptions } = await import("bysquare/pay");
  const payment = {
    type: PaymentOptions.PaymentOrder,
    amount: numericAmount,
    currencyCode: CurrencyCode.EUR,
    beneficiary: { name: String(beneficiaryName || "").trim().slice(0, 70) },
    bankAccounts: [{ iban: normalizedIban }],
    ...(paymentSymbol(variableSymbol, 10, "Variabilný symbol")
      ? { variableSymbol: paymentSymbol(variableSymbol, 10, "Variabilný symbol") }
      : {}),
    ...(paymentSymbol(constantSymbol, 4, "Konštantný symbol")
      ? { constantSymbol: paymentSymbol(constantSymbol, 4, "Konštantný symbol") }
      : {}),
    ...(paymentSymbol(specificSymbol, 10, "Špecifický symbol")
      ? { specificSymbol: paymentSymbol(specificSymbol, 10, "Špecifický symbol") }
      : {}),
    ...(dueDate ? { paymentDueDate: dueDate } : {}),
    ...(paymentNote ? { paymentNote: String(paymentNote).slice(0, 140) } : {}),
  };
  if (!payment.beneficiary.name) throw new Error("Chýba názov prijímateľa platby.");

  const payload = encode({ payments: [payment] });
  const dataUrl = await QRCode.toDataURL(payload, {
    errorCorrectionLevel: "M",
    margin: 4,
    width: 600,
  });
  return { payload, dataUrl };
}

module.exports = { generatePaymentQr };
