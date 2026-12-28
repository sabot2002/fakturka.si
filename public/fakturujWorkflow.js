const fakturujWorkflow = (() => {
  function usesApi(companyId, settings) {
    const apiAvailability = settings.fakturujApiAvailability;
    const apiConfigured = apiAvailability
      ? apiAvailability[String(companyId)] === true
      : true;
    const companySettings = settings.perCompany?.[String(companyId)] || {};
    return apiConfigured && companySettings.useFakturujApi !== false;
  }

  function canSendToFakturuj(companyId, settings) {
    const companySettings = settings.perCompany?.[String(companyId)] || {};
    return usesApi(companyId, settings) && companySettings.testMode === false;
  }

  function needsAdvanceInvoiceSync(document, settings) {
    return document.docType === "ZP"
      && canSendToFakturuj(document.companyId, settings)
      && !document.remoteId;
  }

  function getDocumentWorkflow(document = {}, settings = {}) {
    const docType = String(document?.docType || "").toUpperCase();
    const apiEnabled = usesApi(document?.companyId, settings);
    const apiLive = canSendToFakturuj(document?.companyId, settings);
    const hasRemoteDocument = Boolean(document?.remoteId);
    const emailSent = Boolean(document?.emailSentAt);
    const remoteStatus = String(document?.remoteStatus || document?.state || "CREATED").toUpperCase();
    const manualDelivery = document?.customerDeliveryMethod === "manual";
    const paidTotal = Math.max(
      0,
      Number(document?.paidTotal) || 0,
      Number(document?.remotePaidTotal) || 0,
    );
    const remainingAmount = Number(document?.remainingAmount);
    const hasPayment = paidTotal > 0
      || ["PAID", "PARTIALLY_PAID", "CONVERTED_TO_INVOICE"].includes(remoteStatus);
    const isPaid = document?.isPaid === true
      || document?.isPaid === "true"
      || ["PAID", "CONVERTED_TO_INVOICE"].includes(remoteStatus)
      || (hasPayment && Number.isFinite(remainingAmount) && remainingAmount <= 0.001);
    const isCanceled = ["CANCELED", "CANCELLED"].includes(remoteStatus);
    const hasSettlementInvoice = Boolean(document?.hasSettlementInvoice)
      || remoteStatus === "CONVERTED_TO_INVOICE";
    const hasAdvanceInvoice = Boolean(document?.hasAdvanceInvoice)
      || remoteStatus === "PARTIALLY_INVOICED";
    const isVatPayer = document?.isVatPayer === true;
    const steps = [];
    let nextAction = "Doklad je vybavený.";
    let nextStepId = null;
    let nextStepStatus = "done";
    let attention = false;

    const setNextAction = (id, action, status = "pending", needsAttention = true) => {
      nextAction = action;
      nextStepId = id;
      nextStepStatus = status;
      attention = needsAttention;
    };
    const customerAction = {
      CP: "Odoslať cenovú ponuku zákazníkovi.",
      ZP: "Odoslať zálohovú faktúru zákazníkovi.",
      PP: "Odoslať faktúru zákazníkovi.",
      VF: "Odoslať vyúčtovaciu faktúru zákazníkovi.",
      DP: "Odoslať dobropis zákazníkovi.",
      DDP: "Odoslať daňový doklad zákazníkovi.",
      DL: "Odoslať dodací list zákazníkovi.",
    }[docType] || "Odoslať doklad zákazníkovi.";
    const advanceInvoiceNextAction = document?.advanceInvoicePaid
      ? "Zálohová faktúra je zaplatená. Vyúčtovaciu faktúru vytvorte z detailu ZP."
      : document?.advanceInvoiceSent
        ? "Zálohová faktúra bola odoslaná. Ďalší krok sledujte v jej detaile."
        : "Otvorte zálohovú faktúru a odošlite ju zákazníkovi.";

    if (["CP", "ZP", "PP", "VF", "DP"].includes(docType)) {
      if (!apiEnabled) {
        steps.push({
          id: "fakturuj",
          label: "Fakturuj.si",
          status: "not-required",
          detail: "Táto firma nepoužíva synchronizáciu s Fakturuj.si.",
        });
      } else if (hasRemoteDocument) {
        steps.push({
          id: "fakturuj",
          label: "Fakturuj.si",
          status: "done",
          detail: `Doklad je synchronizovaný${document.remoteNumber ? ` pod číslom ${document.remoteNumber}` : ""}. Stav: ${remoteStatus}.`,
        });
      } else if (docType === "DP") {
        const parentInvoiceLinked = Boolean(document?.parentInvoiceRemoteId);
        steps.push({
          id: "fakturuj",
          label: "Fakturuj.si",
          status: parentInvoiceLinked ? apiLive ? "pending" : "blocked" : "blocked",
          detail: parentInvoiceLinked
            ? apiLive
              ? "Dobropis ešte nebol vytvorený vo Fakturuj.si."
              : "Odosielanie do Fakturuj.si je vypnuté v testovacom režime."
            : "Najskôr synchronizujte pôvodnú faktúru; dobropis sa vytvára priamo k nej.",
        });
      } else if (!apiLive) {
        steps.push({
          id: "fakturuj",
          label: "Fakturuj.si",
          status: "blocked",
          detail: "Odosielanie do Fakturuj.si je vypnuté v testovacom režime.",
        });
      } else {
        steps.push({
          id: "fakturuj",
          label: "Fakturuj.si",
          status: "pending",
          detail: "Doklad ešte nie je synchronizovaný.",
        });
      }
    }

    if (docType === "DDP") {
      steps.push({
        id: "fakturuj",
        label: "Fakturuj.si",
        status: "not-required",
        detail: "Daňový doklad k prijatej platbe sa vytvára lokálne.",
      });
    }

    steps.push({
      id: "customer",
      label: "Zákazník",
      status: emailSent ? "done" : "pending",
      detail: emailSent
        ? manualDelivery
          ? "Doklad bol označený ako odoslaný iným spôsobom."
          : "E-mail bol odoslaný."
        : "Doklad ešte nebol odoslaný zákazníkovi.",
    });

    if (document?.xmlDeliveryStatus) {
      const xmlDeliveryStatus = String(document.xmlDeliveryStatus).toLowerCase();
      steps.push({
        id: "xml-delivery",
        label: "XML zákazníkovi",
        status: xmlDeliveryStatus === "pending"
          ? "pending"
          : ["sent", "delivered"].includes(xmlDeliveryStatus)
            ? "done"
            : "unknown",
        detail: xmlDeliveryStatus === "pending"
          ? "E-mail bol odoslaný bez XML; doposielajte XML z detailu dokladu."
          : ["sent", "delivered"].includes(xmlDeliveryStatus)
            ? "XML bolo priložené k e-mailu zákazníkovi."
            : `Stav odoslania XML: ${xmlDeliveryStatus}.`,
      });
    }

    if (["PP", "VF", "DP"].includes(docType)) {
      const peppolStatus = String(document?.peppolStatus || "").toLowerCase();
      const knownPeppolStatus = [
        "sent",
        "delivered",
        "failed",
        "pending",
        "held",
        "not-configured",
        "rejected",
        "undeliverable",
      ].includes(peppolStatus);
      const fsReportState = String(document?.peppolFsReportState || "").toLowerCase();
      const fsReportDetail = fsReportState
        ? ` Hlásenie Finančnej správy: ${fsReportState}${
          document?.peppolFsReportReason ? ` (${document.peppolFsReportReason})` : ""
        }.`
        : "";
      const peppolDetails = {
        sent: "Prístupový bod prevzal doklad; doručenie zákazníkovi ešte nie je potvrdené.",
        delivered: "Prístupový bod zákazníka potvrdil doručenie.",
        failed: "Odoslanie cez Peppol zlyhalo; e-mail mohol byť odoslaný.",
        pending: "Odovzdanie cez Peppol alebo potvrdenie doručenia ešte prebieha.",
        held: "Odoslanie cez Peppol je pozdržané do odoslania zákazníkovi.",
        "not-configured": "Firma nemá aktívne a overené odosielanie e-faktúr cez Fakturuj.si.",
        rejected: "Prístupový bod zákazníka e-faktúru odmietol; skontrolujte dôvod vo Fakturuj.si.",
        undeliverable: "Zákazníkovi sa e-faktúra cez Peppol nedoručila; overte jeho registráciu.",
      };
      if (peppolStatus === "held" && document?.peppolStatusReason === "admin_disabled") {
        peppolDetails.held = "Odosielanie cez Peppol je zablokované nastavením administrátora.";
      }
      steps.push({
        id: "peppol",
        label: "E-faktúra / Peppol",
        status: knownPeppolStatus
          ? ["failed", "rejected", "undeliverable"].includes(peppolStatus)
            ? "failed"
            : ["not-configured"].includes(peppolStatus)
              ? "unknown"
              : peppolStatus
          : docType === "DP" && !hasRemoteDocument
            ? apiEnabled ? "blocked" : "unknown"
            : hasRemoteDocument
              ? "unknown"
              : apiEnabled && apiLive
                ? "pending"
                : "unknown",
        detail: knownPeppolStatus
          ? `${peppolDetails[peppolStatus]}${fsReportDetail}`
          : docType === "DP" && !hasRemoteDocument
            ? "Najskôr synchronizujte pôvodnú faktúru a vytvorte dobropis vo Fakturuj.si."
            : hasRemoteDocument
              ? document?.peppolStatus === "unknown" && document?.peppolStatusReason
                ? `Výsledok volania API sa nepodarilo potvrdiť (${document.peppolStatusReason}); skontrolujte stav vo Fakturuj.si.`
                : "Doručenie spravuje Fakturuj.si; potvrdený stav zatiaľ nie je dostupný v aplikácii."
              : apiEnabled && apiLive
                ? "Stav e-faktúry bude možné overiť po synchronizácii."
                : "Stav e-faktúry sa v aplikácii nedá sledovať; overte ho u digitálneho poštára.",
      });
    }

    if (docType === "DDP") {
      const peppolStatus = String(document?.peppolStatus || "").toLowerCase();
      const knownPeppolStatus = ["sent", "delivered", "failed", "pending"].includes(peppolStatus);
      steps.push({
        id: "peppol",
        label: "E-faktúra / Peppol",
        status: knownPeppolStatus
          ? peppolStatus
          : isVatPayer
            ? "blocked"
            : "not-required",
        detail: knownPeppolStatus
          ? `Stav doručenia: ${peppolStatus}.`
          : isVatPayer
            ? "Aplikácia DDP neposiela cez Fakturuj.si/Peppol; doručenie na finančnú správu tu nie je potvrdené."
            : "Firma nie je platiteľom DPH; tento krok sa podľa nastavení firmy nevyžaduje.",
      });
    }

    if (docType === "CP") {
      const approvalKnown = ["ACCEPTED", "ORDERED", "REJECTED"].includes(remoteStatus);
      const approved = ["ACCEPTED", "ORDERED"].includes(remoteStatus);
      steps.push({
        id: "approval",
        label: "Schválenie zákazníkom",
        status: remoteStatus === "REJECTED"
          ? "failed"
          : approved
            ? "done"
            : "waiting",
        detail: approvalKnown
          ? `Fakturuj.si eviduje stav ${remoteStatus}.`
          : "Čaká sa na rozhodnutie zákazníka.",
      });
      steps.push({
        id: "conversion",
        label: "Zálohová / vyúčtovacia faktúra",
        status: hasSettlementInvoice
          ? "done"
          : hasAdvanceInvoice
            ? "waiting"
            : !approved
            ? "waiting"
            : "pending",
        detail: hasSettlementInvoice
          ? "K cenovej ponuke už existuje vyúčtovacia faktúra."
          : hasAdvanceInvoice && document?.advanceInvoicePaid
            ? advanceInvoiceNextAction
            : hasAdvanceInvoice && document?.advanceInvoiceSent
              ? advanceInvoiceNextAction
              : hasAdvanceInvoice
                ? advanceInvoiceNextAction
                : !approved
            ? "Po schválení zákazníkom vytvorte zálohovú alebo vyúčtovaciu faktúru."
              : "Po schválení vytvorte zálohovú alebo vyúčtovaciu faktúru.",
      });
    }

    if (docType === "ZP") {
      const paymentStatus = isCanceled
        ? "not-required"
        : isPaid
          ? "done"
          : "waiting";
      steps.push({
        id: "payment",
        label: "Prijatá platba",
        status: paymentStatus,
        detail: isCanceled
          ? "Zálohová faktúra je stornovaná."
          : isPaid
            ? `Zaevidované úhrady: ${paidTotal.toFixed(2)} €.`
            : hasPayment && Number.isFinite(remainingAmount) && remainingAmount > 0
              ? `Čaká sa na doplatenie ${remainingAmount.toFixed(2)} €; po prijatí platby ju zaevidujte.`
              : Number.isFinite(remainingAmount) && remainingAmount > 0
                ? `Čaká sa na úhradu ${remainingAmount.toFixed(2)} €.`
                : "Po prijatí platby ju zaevidujte.",
      });
      if (hasPayment && isVatPayer) {
        const paymentWithTaxDocument = Array.isArray(document?.payments)
          ? document.payments.find((payment) => payment.taxDocumentNumber)
          : null;
        const recordedTaxDocumentNumber = document?.taxDocumentNumber
          || paymentWithTaxDocument?.taxDocumentNumber;
        const hasTaxDocument = Boolean(
          document?.hasTaxDocument || recordedTaxDocumentNumber,
        );
        steps.push({
          id: "tax-document",
          label: "DDP",
          status: hasTaxDocument
            ? "done"
            : document?.remoteTaxDocumentMayExist
              ? "unknown"
              : "pending",
          detail: hasTaxDocument
            ? `Daňový doklad k prijatej platbe${recordedTaxDocumentNumber ? ` ${recordedTaxDocumentNumber}` : ""} je vytvorený.`
            : document?.remoteTaxDocumentMayExist
              ? "Fakturuj.si mohlo vystaviť DDP automaticky; overte ho tam, aby nevznikol duplikát."
              : "Overte automatické vystavenie DDP vo Fakturuj.si alebo ho vystavte z histórie platieb.",
        });
      }
      const hasSettlementInvoice = Boolean(document?.hasSettlementInvoice)
        || remoteStatus === "CONVERTED_TO_INVOICE";
      steps.push({
        id: "settlement",
        label: "Vyúčtovacia faktúra",
        status: hasSettlementInvoice
          ? "done"
          : isPaid
            ? "pending"
            : "waiting",
        detail: hasSettlementInvoice
          ? "Vyúčtovacia faktúra už bola vytvorená."
          : isPaid
            ? "Záloha je uhradená; môžete vytvoriť vyúčtovaciu faktúru."
            : "Vyúčtovaciu faktúru vytvorte po úplnom uhradení zálohovej faktúry.",
      });
    }

    if (["PP", "VF"].includes(docType)) {
      const paymentStatus = isCanceled
        ? "not-required"
        : isPaid
          ? "done"
          : "waiting";
      steps.push({
        id: "payment",
        label: "Úhrada faktúry",
        status: paymentStatus,
        detail: isCanceled
          ? "Faktúra je stornovaná."
          : isPaid
            ? `Zaevidované úhrady: ${paidTotal.toFixed(2)} €.`
            : hasPayment && Number.isFinite(remainingAmount)
              ? `Čaká sa na doplatenie ${remainingAmount.toFixed(2)} €.`
              : "Čaká sa na úhradu faktúry; po prijatí platbu zaevidujte.",
      });
    }

    if (docType === "DP") {
      const settlementState = String(document?.settlement?.state || "OPEN").toUpperCase();
      const settled = ["SETTLED", "REFUNDED"].includes(settlementState);
      steps.push({
        id: "settlement",
        label: "Vyrovnanie dobropisu",
        status: settled ? "done" : "waiting",
        detail: settled
          ? `Dobropis je ${settlementState === "REFUNDED" ? "vrátený" : "započítaný"}.`
          : "Po dohode so zákazníkom dobropis započítajte alebo vráťte.",
      });
    }

    const syncStep = steps.find((step) => step.id === "fakturuj");
    if (docType === "CP" && hasAdvanceInvoice) {
      setNextAction(null, advanceInvoiceNextAction, "waiting", false);
    } else if (syncStep?.status === "pending") {
      setNextAction("fakturuj", "Synchronizovať doklad s Fakturuj.si.");
    } else if (docType === "DP" && syncStep?.status === "blocked" && apiLive) {
      setNextAction("fakturuj", syncStep.detail, "blocked");
    } else if (!emailSent) {
      setNextAction("customer", customerAction);
    } else if (steps.find((step) => step.id === "xml-delivery")?.status === "pending") {
      setNextAction("xml-delivery", "Doposlať chýbajúce XML zákazníkovi.");
    } else if (syncStep?.status === "blocked" && apiEnabled && docType !== "DP") {
      setNextAction("fakturuj", syncStep.detail, "blocked");
    } else if (docType === "CP") {
      if (remoteStatus === "REJECTED") {
        setNextAction(null, "Cenová ponuka bola odmietnutá; ďalší postup dohodnite so zákazníkom.", "done", false);
      } else if (hasSettlementInvoice) {
        setNextAction(null, "Cenová ponuka je vyfakturovaná.", "done", false);
      } else if (["ACCEPTED", "ORDERED", "PARTIALLY_INVOICED"].includes(remoteStatus)) {
        setNextAction("conversion", "Vytvoriť zálohovú alebo vyúčtovaciu faktúru.");
      } else {
        setNextAction("approval", "Čakať na rozhodnutie zákazníka.", "waiting", false);
      }
    } else if (docType === "ZP") {
      if (isCanceled) {
        setNextAction(null, "Zálohová faktúra je stornovaná.", "done", false);
      } else if (hasSettlementInvoice) {
        setNextAction(null, "Zálohová faktúra je vyúčtovaná.", "done", false);
      } else if (isPaid) {
        const taxDocumentStep = steps.find((step) => step.id === "tax-document");
        const taxNote = taxDocumentStep && taxDocumentStep.status !== "done"
          ? " Pri platiteľovi DPH najprv overte DDP, aby nevznikol duplikát."
          : "";
        setNextAction("settlement", `Vytvoriť vyúčtovaciu faktúru.${taxNote}`);
      } else {
        const paymentNote = hasPayment && Number.isFinite(remainingAmount)
          ? `Po prijatí ďalšej platby ju zaevidovať (zostáva ${remainingAmount.toFixed(2)} €).`
          : "Čakať na úhradu; po pripísaní ju zaevidovať.";
        setNextAction("payment", paymentNote, "waiting", false);
      }
    } else if (["PP", "VF"].includes(docType)) {
      const peppolStep = steps.find((step) => step.id === "peppol");
      if (isCanceled) {
        setNextAction(null, "Faktúra je stornovaná.", "done", false);
      } else if (peppolStep?.status === "failed") {
        setNextAction("peppol", "Riešiť chybu doručenia e-faktúry vo Fakturuj.si.", "failed");
      } else if (peppolStep?.status === "unknown") {
        setNextAction(
          "peppol",
          hasRemoteDocument
            ? "Overiť stav e-faktúry vo Fakturuj.si."
            : "Overiť spôsob odoslania e-faktúry u digitálneho poštára.",
          "unknown",
        );
      } else if (peppolStep?.status === "pending") {
        setNextAction("peppol", "Počkať na synchronizáciu a potvrdenie e-faktúry.", "waiting", false);
      } else if (isPaid) {
        setNextAction(null, "Faktúra je uhradená.", "done", false);
      } else {
        setNextAction("payment", "Sledovať úhradu faktúry; po prijatí platbu zaevidovať.", "waiting", false);
      }
    } else if (docType === "DP") {
      const peppolStep = steps.find((step) => step.id === "peppol");
      const settlementStep = steps.find((step) => step.id === "settlement");
      if (peppolStep?.status === "blocked") {
        setNextAction("peppol", peppolStep.detail, "blocked");
      } else if (peppolStep?.status === "unknown") {
        setNextAction("peppol", "Overiť spôsob elektronického doručenia dobropisu.", "unknown");
      } else if (peppolStep?.status === "failed") {
        setNextAction("peppol", "Riešiť chybu doručenia dobropisu.", "failed");
      } else if (peppolStep?.status === "pending") {
        setNextAction("peppol", "Počkať na potvrdenie doručenia dobropisu.", "waiting", false);
      } else if (settlementStep?.status !== "done") {
        setNextAction("settlement", settlementStep.detail, "waiting", false);
      } else {
        setNextAction(null, "Dobropis je vybavený.", "done", false);
      }
    } else if (docType === "DDP") {
      const peppolStep = steps.find((step) => step.id === "peppol");
      if (peppolStep?.status === "blocked") {
        setNextAction("peppol", "Overiť a odoslať DDP cez digitálneho poštára mimo aplikácie.", "blocked");
      } else if (peppolStep?.status === "failed") {
        setNextAction("peppol", "Riešiť chybu doručenia DDP.", "failed");
      } else if (peppolStep?.status === "unknown") {
        setNextAction("peppol", "Overiť stav doručenia DDP.", "unknown");
      } else if (peppolStep?.status === "pending") {
        setNextAction("peppol", "Počkať na potvrdenie doručenia DDP.", "waiting", false);
      }
    } else if (docType === "DL") {
      setNextAction(null, emailSent ? "Dodací list bol odoslaný zákazníkovi." : "Odoslať dodací list zákazníkovi.", emailSent ? "done" : "pending", !emailSent);
    }

    return {
      docType,
      emailBlockedUntilSync: apiLive
        && !hasRemoteDocument
        && ["CP", "ZP", "PP", "VF", "DP"].includes(docType),
      nextAction,
      nextStepId,
      nextStepStatus,
      attention,
      steps,
    };
  }

  return { usesApi, canSendToFakturuj, needsAdvanceInvoiceSync, getDocumentWorkflow };
})();

if (typeof window !== "undefined") {
  window.fakturujWorkflow = fakturujWorkflow;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = fakturujWorkflow;
}
