const assert = require("node:assert/strict");
const test = require("node:test");
const {
  canSendToFakturuj,
  getDocumentWorkflow,
  needsAdvanceInvoiceSync,
  usesApi,
} = require("../public/fakturujWorkflow");

const liveSettings = {
  fakturujApiAvailability: { vertis: true },
  perCompany: {
    vertis: { useFakturujApi: true, testMode: false },
  },
};

test("requires configured, enabled API and live mode for sending", () => {
  assert.equal(usesApi("vertis", liveSettings), true);
  assert.equal(canSendToFakturuj("vertis", liveSettings), true);
  assert.equal(canSendToFakturuj("other", liveSettings), false);
  assert.equal(canSendToFakturuj("vertis", {
    ...liveSettings,
    perCompany: { vertis: { useFakturujApi: true, testMode: true } },
  }), false);
});

test("guides only unsynchronized advance invoices to Fakturuj.si", () => {
  assert.equal(needsAdvanceInvoiceSync({
    docType: "ZP",
    companyId: "vertis",
    remoteId: null,
  }, liveSettings), true);
  assert.equal(needsAdvanceInvoiceSync({
    docType: "ZP",
    companyId: "vertis",
    remoteId: "remote-1",
  }, liveSettings), false);
  assert.equal(needsAdvanceInvoiceSync({
    docType: "CP",
    companyId: "vertis",
    remoteId: null,
  }, liveSettings), false);
  assert.equal(needsAdvanceInvoiceSync({
    docType: "ZP",
    companyId: "vertis",
    remoteId: null,
  }, {
    ...liveSettings,
    perCompany: { vertis: { useFakturujApi: true, testMode: true } },
  }), false);
});

test("keeps Fakturuj synchronization separate from customer delivery for an advance invoice", () => {
  const workflow = getDocumentWorkflow({
    docType: "ZP",
    companyId: "vertis",
    remoteId: "advance-1",
    remoteNumber: "ZP26001",
    remoteStatus: "CREATED",
    emailSentAt: null,
    remainingAmount: 100,
  }, liveSettings);

  assert.equal(workflow.emailBlockedUntilSync, false);
  assert.equal(workflow.nextAction, "Odoslať zálohovú faktúru zákazníkovi.");
  assert.equal(workflow.nextStepId, "customer");
  assert.equal(workflow.attention, true);
  assert.equal(workflow.steps.find(({ id }) => id === "fakturuj").status, "done");
  assert.equal(workflow.steps.find(({ id }) => id === "customer").status, "pending");
  assert.equal(workflow.steps.find(({ id }) => id === "payment").status, "waiting");
});

test("blocks customer email until a live API document is synchronized", () => {
  const workflow = getDocumentWorkflow({
    docType: "ZP",
    companyId: "vertis",
    remoteId: null,
    emailSentAt: null,
  }, liveSettings);

  assert.equal(workflow.emailBlockedUntilSync, true);
  assert.equal(workflow.nextAction, "Synchronizovať doklad s Fakturuj.si.");
});

test("requires live synchronization before a CP can be sent and tracks approval separately", () => {
  const unsynchronized = getDocumentWorkflow({
    docType: "CP",
    companyId: "vertis",
    remoteId: null,
    emailSentAt: null,
  }, liveSettings);
  assert.equal(unsynchronized.emailBlockedUntilSync, true);
  assert.equal(unsynchronized.steps.find(({ id }) => id === "approval").status, "waiting");

  const approved = getDocumentWorkflow({
    docType: "CP",
    companyId: "vertis",
    remoteId: "quotation-1",
    remoteStatus: "ACCEPTED",
    emailSentAt: "2026-12-08T10:00:00.000Z",
  }, liveSettings);
  assert.equal(approved.emailBlockedUntilSync, false);
  assert.equal(approved.steps.find(({ id }) => id === "approval").status, "done");
  assert.equal(approved.nextAction, "Vytvoriť zálohovú alebo vyúčtovaciu faktúru.");
});

test("moves a quotation workflow to its advance invoice once the advance invoice exists", () => {
  const sentAdvanceInvoice = getDocumentWorkflow({
    docType: "CP",
    companyId: "vertis",
    remoteId: "quotation-1",
    remoteStatus: "ACCEPTED",
    hasAdvanceInvoice: true,
    advanceInvoiceSent: true,
  }, liveSettings);

  assert.equal(sentAdvanceInvoice.nextStepId, null);
  assert.match(sentAdvanceInvoice.nextAction, /Zálohová faktúra bola odoslaná/);

  const paidAdvanceInvoice = getDocumentWorkflow({
    docType: "CP",
    companyId: "vertis",
    remoteId: "quotation-1",
    remoteStatus: "ACCEPTED",
    hasAdvanceInvoice: true,
    advanceInvoicePaid: true,
  }, liveSettings);

  assert.equal(paidAdvanceInvoice.nextStepId, null);
  assert.match(paidAdvanceInvoice.nextAction, /Vyúčtovaciu faktúru vytvorte z detailu ZP/);
});

test("does not claim that a customer email was sent when only the remote document exists", () => {
  const workflow = getDocumentWorkflow({
    docType: "PP",
    companyId: "vertis",
    remoteId: "invoice-1",
    remoteStatus: "CREATED",
    emailSentAt: null,
  }, liveSettings);

  assert.equal(workflow.steps.find(({ id }) => id === "customer").status, "pending");
  assert.equal(workflow.steps.find(({ id }) => id === "peppol").status, "unknown");
});

test("shows that invoice Peppol delivery is held until customer email and separates FS reporting", () => {
  const held = getDocumentWorkflow({
    docType: "PP",
    companyId: "vertis",
    remoteId: "invoice-1",
    peppolStatus: "held",
  }, liveSettings);
  const heldStep = held.steps.find(({ id }) => id === "peppol");
  assert.equal(heldStep.status, "held");
  assert.match(heldStep.detail, /pozdržané do odoslania zákazníkovi/);

  const failedToCheck = getDocumentWorkflow({
    docType: "PP",
    companyId: "vertis",
    remoteId: "invoice-1",
    peppolStatus: "unknown",
    peppolStatusReason: "request_failed",
    emailSentAt: "2026-12-08T10:00:00.000Z",
  }, liveSettings);
  assert.match(
    failedToCheck.steps.find(({ id }) => id === "peppol").detail,
    /Výsledok volania API sa nepodarilo potvrdiť/,
  );

  const reported = getDocumentWorkflow({
    docType: "VF",
    companyId: "vertis",
    remoteId: "invoice-2",
    peppolStatus: "delivered",
    peppolFsReportState: "not_required",
    peppolFsReportReason: "issuer_no_vat_id",
  }, liveSettings);
  const reportedStep = reported.steps.find(({ id }) => id === "peppol");
  assert.equal(reportedStep.status, "delivered");
  assert.match(reportedStep.detail, /Hlásenie Finančnej správy: not_required \(issuer_no_vat_id\)/);
});

test("distinguishes manual customer delivery and continues partial advance payments", () => {
  const manualDelivery = getDocumentWorkflow({
    docType: "PP",
    companyId: "vertis",
    remoteId: "invoice-1",
    emailSentAt: "2026-12-08T10:00:00.000Z",
    customerDeliveryMethod: "manual",
  }, liveSettings);
  assert.equal(
    manualDelivery.steps.find(({ id }) => id === "customer").detail,
    "Doklad bol označený ako odoslaný iným spôsobom.",
  );

  const partialPayment = getDocumentWorkflow({
    docType: "ZP",
    companyId: "vertis",
    remoteId: "advance-1",
    emailSentAt: "2026-12-08T10:00:00.000Z",
    paidTotal: 40,
    remainingAmount: 60,
    isVatPayer: true,
    remoteTaxDocumentMayExist: true,
  }, liveSettings);
  assert.equal(partialPayment.nextAction, "Po prijatí ďalšej platby ju zaevidovať (zostáva 60.00 €).");
  assert.equal(partialPayment.nextStepId, "payment");
  assert.equal(partialPayment.attention, false);
  assert.equal(partialPayment.steps.find(({ id }) => id === "payment").status, "waiting");
  assert.equal(partialPayment.steps.find(({ id }) => id === "tax-document").status, "unknown");
});

test("requires a synchronized source invoice before creating a remote credit note", () => {
  const blocked = getDocumentWorkflow({
    docType: "DP",
    companyId: "vertis",
    remoteId: null,
  }, liveSettings);

  assert.equal(blocked.steps.find(({ id }) => id === "fakturuj").status, "blocked");
  assert.equal(blocked.nextStepId, "fakturuj");
  assert.match(blocked.nextAction, /pôvodnú faktúru/);
  assert.equal(blocked.emailBlockedUntilSync, true);

  const ready = getDocumentWorkflow({
    docType: "DP",
    companyId: "vertis",
    remoteId: null,
    parentInvoiceRemoteId: "remote-invoice-1",
  }, liveSettings);
  assert.equal(ready.steps.find(({ id }) => id === "fakturuj").status, "pending");
  assert.equal(ready.nextStepId, "fakturuj");

  const synced = getDocumentWorkflow({
    docType: "DP",
    companyId: "vertis",
    remoteId: "remote-credit-note-1",
    emailSentAt: null,
    peppolStatus: "held",
  }, liveSettings);
  assert.equal(synced.nextStepId, "customer");
  assert.match(synced.nextAction, /Odoslať dobropis/);
});

test("guides a paid advance invoice to settlement and calls out DDP verification", () => {
  const workflow = getDocumentWorkflow({
    docType: "ZP",
    companyId: "vertis",
    remoteId: "advance-1",
    remoteStatus: "PAID",
    emailSentAt: "2026-12-08T10:00:00.000Z",
    isVatPayer: true,
    paidTotal: 90,
    remainingAmount: 0,
    remoteTaxDocumentMayExist: true,
  }, liveSettings);

  assert.equal(workflow.nextStepId, "settlement");
  assert.equal(workflow.attention, true);
  assert.match(workflow.nextAction, /Vytvoriť vyúčtovaciu faktúru/);
  assert.match(workflow.nextAction, /overte DDP/);
  assert.equal(workflow.steps.find(({ id }) => id === "tax-document").status, "unknown");
  assert.equal(workflow.steps.find(({ id }) => id === "settlement").status, "pending");
});

test("prioritizes resending missing invoice XML after the customer email", () => {
  const workflow = getDocumentWorkflow({
    docType: "PP",
    companyId: "vertis",
    remoteId: "invoice-1",
    remoteStatus: "SENT",
    emailSentAt: "2026-12-08T10:00:00.000Z",
    xmlDeliveryStatus: "pending",
    peppolStatus: "delivered",
  }, liveSettings);

  assert.equal(workflow.nextStepId, "xml-delivery");
  assert.equal(workflow.attention, true);
  assert.equal(workflow.steps.find(({ id }) => id === "xml-delivery").status, "pending");
});

test("shows the DDP Peppol limitation for VAT payers and completes a sent delivery note", () => {
  const ddp = getDocumentWorkflow({
    docType: "DDP",
    companyId: "vertis",
    isVatPayer: true,
    emailSentAt: "2026-12-08T10:00:00.000Z",
  }, liveSettings);
  assert.equal(ddp.nextStepId, "peppol");
  assert.equal(ddp.nextStepStatus, "blocked");
  assert.match(ddp.nextAction, /mimo aplikácie/);

  const deliveryNote = getDocumentWorkflow({
    docType: "DL",
    companyId: "vertis",
    emailSentAt: "2026-12-08T10:00:00.000Z",
  }, liveSettings);
  assert.equal(deliveryNote.nextStepId, null);
  assert.match(deliveryNote.nextAction, /odoslaný zákazníkovi/);
});
