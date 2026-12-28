// quotation_api.js

function setActiveCompany(companyId) {
  if (!companyId) return;
  const companySelect = document.getElementById("globalCompanySelect");
  if (companySelect && Array.from(companySelect.options).some((option) => option.value === String(companyId))) {
    companySelect.value = String(companyId);
  }
  localStorage.setItem("activeCompanyId", String(companyId));
}

function loadSklad(companyId = null) {
  if (!companyId) companyId = document.getElementById("companySelect").value;
  if (!companyId) {
    skladItems = [];
    window.isSkladValid = false;
    return;
  }
  fetch(`/api/items?companyId=${encodeURIComponent(companyId)}`)
    .then(async (res) => {
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Server neodpovedá."); }
      return res.json();
    }).then((data) => {
      skladItems = data.map((item) => { const cleanItem = {}; for (let key in item) { if (item.hasOwnProperty(key)) cleanItem[key.trim()] = item[key]; } return cleanItem; });
      window.isSkladValid = true;
    }).catch((err) => {
      console.error(err); skladItems = []; window.isSkladValid = false;
      alert(`CHYBA: Nepodarilo sa načítať cenník firmy ${companyId}.`);
    });
}

function loadPaymentQrCode(documentId, docType) {
  const qrBlock = document.getElementById("p-payment-qr-block");
  const qrImage = document.getElementById("p-payment-qr");
  const warning = document.getElementById("p-payment-qr-warning");
  if (!qrBlock || !qrImage || !warning) return Promise.resolve();

  qrBlock.style.display = "none";
  warning.style.display = "none";
  qrImage.removeAttribute("src");
  if (!["ZP", "PP", "VF"].includes(docType)) return Promise.resolve();

  return fetch(`/api/documents/${encodeURIComponent(documentId)}/payment-qr`)
    .then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "QR kód sa nepodarilo vytvoriť.");
      if (data.available) {
        qrImage.src = data.dataUrl;
        await qrImage.decode();
        qrBlock.style.display = "block";
      } else if (data.warning) {
        warning.textContent = data.reason;
        warning.style.display = "block";
      }
    })
    .catch((error) => {
      console.error("Platobný QR kód:", error);
      warning.textContent = error.message;
      warning.style.display = "block";
    });
}

async function issueAdvancePaymentTaxDocument(paymentId, button) {
    if (!currentSavedId || !paymentId) return;
    button.disabled = true;
    button.textContent = "Vystavujem...";
    try {
      const response = await fetch(
        `/api/documents/${encodeURIComponent(currentSavedId)}/payments/${encodeURIComponent(paymentId)}/tax-document`,
        { method: "POST" },
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "DDP sa nepodarilo vystaviť.");
      }
      alert(`Daňový doklad k prijatej platbe bol vystavený: ${data.taxDocumentNumber}`);
      window.location.reload();
    } catch (error) {
      alert(`Chyba pri vystavení DDP: ${error.message}`);
      button.disabled = false;
      button.textContent = "Vystaviť DDP";
    }
}

function highlightNextDocumentStep(doc, loadedDocType, usesFakturujApi) {
  const actionIds = [
    "createZpBtn",
    "sendEmailBtn",
    "saveInvoiceStatusBtn",
    "printDocumentBtn",
  ];
  const actions = Object.fromEntries(actionIds.map((id) => [id, document.getElementById(id)]));
  Object.values(actions).forEach((button) => button?.classList.remove("next-step-attention"));

  const visibleAction = (id) => {
    const button = actions[id];
    return button && button.style.display !== "none" && !button.disabled ? button : null;
  };

  const nextActions = [];
  if (loadedDocType === "CP") {
    if (usesFakturujApi && !doc.remoteId) {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (doc.remoteId && doc.remoteChangesPending && !window.isRemoteQuotationStateLocked) {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (doc.remoteId) {
      nextActions.push(visibleAction("printDocumentBtn"));
      if (!doc.emailSentAt) nextActions.push(visibleAction("sendEmailBtn"));
    } else {
      nextActions.push(visibleAction("createZpBtn"));
    }
  } else if (loadedDocType === "ZP") {
    if (doc.remoteChangesPending === true || doc.remoteChangesPending === "true") {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (usesFakturujApi && !doc.remoteId) {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (!doc.emailSentAt) {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (Number(doc.remainingAmount) > 0) {
      nextActions.push(visibleAction("sendEmailBtn"));
    }
  } else if (loadedDocType === "PP") {
    if (usesFakturujApi && !doc.remoteId) {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (doc.xmlDeliveryStatus === "pending") {
      nextActions.push(visibleAction("sendEmailBtn"));
    } else if (!doc.emailSentAt) {
      nextActions.push(visibleAction("sendEmailBtn"));
    }
  } else if (loadedDocType === "DDP" && !doc.emailSentAt) {
    nextActions.push(visibleAction("sendEmailBtn"));
  }

  nextActions.filter(Boolean).forEach((button) => button.classList.add("next-step-attention"));
}

function companyCanSendToFakturuj(companyId) {
  return window.fakturujWorkflow.canSendToFakturuj(companyId, appSettings);
}

function focusFakturujSyncButton() {
  const button = document.getElementById("pushToFakturujBtn");
  if (!button || button.style.display === "none" || button.disabled) return;
  button.scrollIntoView({ behavior: "smooth", block: "center" });
  button.focus({ preventScroll: true });
}

function loadSavedDocument(id, asInvoice = false) {
  return fetch(`/api/documents/${encodeURIComponent(id)}`)
    .then((res) => res.json())
    .then((doc) => {
      if (doc.error) {
        alert("Chyba pri načítavaní dokumentu: " + doc.error);
        window.location.href = "/dashboard.html";
        return;
      }

      const loadedDocType = doc.docType
        || (String(doc.number || "").includes("ZP") ? "ZP"
          : String(doc.number || "").includes("PP") || String(doc.number || "").includes("FA") ? "PP"
            : "CP");
      window.currentDocumentWorkflow = asInvoice ? null : {
        ...doc,
        docType: loadedDocType,
        isVatPayer: isEditorVatPayer(doc.companySnapshot || {}),
      };
      window.currentDocumentRemoteId = doc.remoteId || null;
      window.currentDocumentEmailSentAt = Boolean(doc.emailSentAt);
      window.currentDocumentXmlDeliveryStatus = doc.xmlDeliveryStatus || null;
      window.currentXmlDeliveryRecipient = doc.xmlDeliveryRecipient || "";
      window.remoteChangesPending = doc.remoteChangesPending === true
        || doc.remoteChangesPending === "true";
      window.paymentQrPromise = loadPaymentQrCode(id, loadedDocType);
      window.currentAdvanceInvoiceNumber = doc.advanceInvoiceNumber || "";
      window.currentAdvanceVariableSymbol = doc.variableSymbol || "";

      if (!asInvoice) {
        docType = loadedDocType;
        parentZpDocument = doc.parentDocument || null;
        parentDpDocument = loadedDocType === "DP" ? doc.parentDocument || null : null;
        window.currentCreditNoteReference = loadedDocType === "DP"
          ? doc.creditNoteReference || doc.parentDocument || null
          : null;
        const advanceAmounts = loadedDocType === "ZP"
          ? getAdvanceInvoiceAmounts(doc)
          : null;
        advanceRequestedAmount = advanceAmounts?.requestedAmount || 0;
        advancePaymentAmount = loadedDocType === "ZP"
          ? advanceAmounts.paidAmount
          : parseCurrencyAmount(doc.summary?.advancePayment);
        window.currentZpRemainingAmount = loadedDocType === "ZP"
          ? Number(doc.remainingAmount ?? Math.max(0, advanceRequestedAmount - Number(doc.paidTotal || 0)))
          : 0;
      }
      updateDocumentReferenceFields();

      currentCompanySnapshot = doc.companySnapshot || null;
      currentClientSnapshot = doc.clientSnapshot || null;
      const usesFakturujApi = companyUsesFakturujApi(doc.companyId);
      const needsAdvanceInvoiceSync = window.fakturujWorkflow.needsAdvanceInvoiceSync(
        { ...doc, docType: loadedDocType },
        appSettings,
      );
      const nextStepNotice = document.getElementById("fakturujNextStepNotice");
      if (nextStepNotice) nextStepNotice.hidden = !needsAdvanceInvoiceSync;
      if (asInvoice) document.getElementById("documentWorkflowStatus").hidden = true;
      
      if (currentCompanySnapshot && currentCompanySnapshot.name) {
        let idx = allCompanies.findIndex((c) => String(c.id) === String(doc.companyId));
        if (idx !== -1) allCompanies[idx] = currentCompanySnapshot;
      }
      if (currentClientSnapshot && currentClientSnapshot.name) {
        let idx = allClients.findIndex((c) => String(c.id) === String(doc.clientId));
        if (idx !== -1) allClients[idx] = currentClientSnapshot;
      }

      if (!asInvoice) {
        const remoteStatus = String(doc.remoteStatus || "CREATED").toUpperCase();
        const rStatus = loadedDocType === "CP" && !doc.remoteId ? "CREATED" : remoteStatus;
        const lockedQuotationStates = ["ACCEPTED", "ORDERED", "PARTIALLY_INVOICED", "CONVERTED_TO_INVOICE"];
        const isRemoteStateLocked = loadedDocType === "CP" && lockedQuotationStates.includes(rStatus);
        window.isRemoteQuotationStateLocked = isRemoteStateLocked;
        const isAdmin = (currentUserSession && currentUserSession.isAdmin)
          || Number(sessionStorage.getItem("adminUnlockedUntil")) > Date.now();
        const isRemoteZpSent = loadedDocType === "ZP" && Boolean(doc.remoteId) && rStatus === "SENT";
        const isRemoteInvoiceIssued = ["PP", "VF", "DP"].includes(loadedDocType) && Boolean(doc.remoteId);
        const hasZpPayments = loadedDocType === "ZP" && (
          doc.remotePaymentsReceived === true
          || Number(doc.remotePaymentCount) > 0
          || Number(doc.remotePaidTotal) > 0
          || Number(doc.paidTotal) > 0
          || ["PAID", "PARTIALLY_PAID", "CONVERTED_TO_INVOICE"].includes(rStatus)
        );
        const hasLocalOnlyZpPayment = loadedDocType === "ZP"
          && Number(doc.paidTotal) > Number(doc.remotePaidTotal || 0)
          && doc.remotePaymentsReceived !== true
          && Number(doc.remotePaymentCount) === 0
          && Number(doc.remotePaidTotal) === 0
          && !["PAID", "PARTIALLY_PAID", "CONVERTED_TO_INVOICE"].includes(rStatus);
        const canAdminResetZpSent = isRemoteZpSent
          && Boolean(isAdmin)
          && doc.remotePaymentStatusVerified === true
          && !hasZpPayments;
        const isLockedByStatus = isRemoteStateLocked || isRemoteZpSent || hasZpPayments;
        const isManuallyLocked = doc.isLocked === true || doc.isLocked === "true";
        isDocLocked = isLockedByStatus || (isManuallyLocked && !isAdmin);
        if (isRemoteInvoiceIssued) isDocLocked = true;
        if (loadedDocType === "DDP") isDocLocked = true;

        const lockWarning = document.getElementById("documentStateLockWarning");
        if (lockWarning && isRemoteInvoiceIssued) {
          lockWarning.textContent = loadedDocType === "DP"
            ? "Dobropis už bol vytvorený vo Fakturuj.si. Jeho obsah je uzamknutý."
            : "Vyúčtovacia faktúra už bola vytvorená vo Fakturuj.si. Jej obsah je uzamknutý; oprava sa vystavuje samostatným opravným dokladom s odkazom na pôvodnú faktúru. Stav a úhrady môžete ďalej synchronizovať.";
          lockWarning.style.display = "block";
        } else if (lockWarning && isRemoteZpSent) {
          if (doc.remotePaymentStatusVerified !== true) {
            lockWarning.textContent = `Prijaté platby vo Fakturuj.si sa nepodarilo overiť${doc.remotePaymentStatusError ? `: ${doc.remotePaymentStatusError}` : "."} Zálohovú faktúru nemožno bezpečne upraviť.`;
          } else if (hasZpPayments) {
            if (hasLocalOnlyZpPayment) {
              lockWarning.replaceChildren(
                document.createTextNode("Úhrada je zaznamenaná lokálne, ale Fakturuj.si stále eviduje stav „Odoslaná zákazníkovi“. "),
              );
              const syncPaymentStatusButton = document.createElement("button");
              syncPaymentStatusButton.type = "button";
              syncPaymentStatusButton.className = "btn btn-small";
              syncPaymentStatusButton.style.marginLeft = "8px";
              syncPaymentStatusButton.textContent = "Synchronizovať stav úhrady";
              syncPaymentStatusButton.addEventListener("click", async () => {
                syncPaymentStatusButton.disabled = true;
                const paymentState = Number(doc.remainingAmount) <= 0.001
                  ? "PAID"
                  : "PARTIALLY_PAID";
                if (await updateRemoteStatus(paymentState)) window.location.reload();
                else syncPaymentStatusButton.disabled = false;
              });
              lockWarning.appendChild(syncPaymentStatusButton);
            } else {
              lockWarning.textContent = "Zálohová faktúra má vo Fakturuj.si zaevidovanú úhradu. Nemožno ju vrátiť do stavu „Vytvorená“ ani upraviť. Teraz môžete \"Vytvoriť vyúčtovaciu faktúru\" a zaslať ju do fakturuj.si a zákazníkovi.";
            }
          } else {
            lockWarning.textContent = isAdmin
              ? "Teraz môžete vrátiť zálohovú faktúru do stavu „Vytvorená“, a odoslať aktualizované údaje do fakturuj.si"
              : "Zálohová faktúra bola odoslaná do Fakturuj.si a zákazníkovi. Iba Administrátor môže vrátiť do stavu „Vytvorená“, a aktualizovať zálohovú faktúru (Ak nebola zaplatená).";
          }
          lockWarning.style.display = "block";
        } else if (lockWarning && isRemoteStateLocked) {
          const stateNames = {
            ACCEPTED: "schválená",
            ORDERED: "objednaná",
            PARTIALLY_INVOICED: "čiastočne vyfakturovaná",
            CONVERTED_TO_INVOICE: "vyfakturovaná",
          };
          lockWarning.textContent = rStatus === "ACCEPTED"
            ? isAdmin
              ? "Teraz môžete vrátiť cenovú ponuku do stavu „Vytvorená“, a odoslať aktualizované údaje do fakturuj.si"
              : "Cenová ponuka je vo Fakturuj.si v stave „schválená“. Iba Administrátor môže vrátiť do stavu „Vytvorená“."
            : `Cenová ponuka je vo Fakturuj.si v stave „${stateNames[rStatus]}“. Po tomto kroku ju nemožno upraviť ani odoslať zmeny.`;
          lockWarning.style.display = "block";
        } else if (lockWarning) {
          lockWarning.style.display = "none";
        }
        
        const companyBtn = document.getElementById("changeCompanyBtn");
        if (companyBtn) {
            companyBtn.disabled = true;
            companyBtn.style.opacity = "0.5";
            companyBtn.title = "Dodávateľa nie je možné zmeniť po uložení.";
        }

        const uniqueId = `${doc.companyId}_${doc.number}`;
        const childDocs = allDocsForCheck.filter((d) => String(d.parentDocument) === String(uniqueId));
        const getChildType = (child) => String(child.docType || child.number || "").toUpperCase();
        const advanceInvoice = childDocs.find((child) =>
          getChildType(child) === "ZP" || getChildType(child).includes("ZP"),
        );
        const hasZpChild = Boolean(advanceInvoice);
        const hasPpChild = childDocs.some((child) =>
          ["PP", "VF"].includes(getChildType(child))
          || getChildType(child).includes("PP")
          || getChildType(child).includes("FA")
          || getChildType(child).includes("VF"),
        );
        const isPaidChild = (child) => {
          const childStatus = String(child.remoteStatus || child.state || "").toUpperCase();
          return child.isPaid === true
            || child.isPaid === "true"
            || ["PAID", "CONVERTED_TO_INVOICE"].includes(childStatus)
            || (Number(child.paidTotal) > 0 && Number(child.remainingAmount) <= 0.001);
        };
        const hasPaidChild = childDocs.some(isPaidChild);
        const advanceInvoiceStatus = String(advanceInvoice?.remoteStatus || advanceInvoice?.state || "").toUpperCase();
        const advanceInvoicePaid = advanceInvoice ? isPaidChild(advanceInvoice) : false;
        const advanceInvoiceSent = Boolean(advanceInvoice?.emailSentAt) || advanceInvoiceStatus === "SENT";
        const isPaid = doc.isPaid === true || doc.isPaid === "true";

        if (window.currentDocumentWorkflow) {
          window.currentDocumentWorkflow = {
            ...window.currentDocumentWorkflow,
            hasAdvanceInvoice: hasZpChild,
            advanceInvoiceSent,
            advanceInvoicePaid,
            hasSettlementInvoice: hasPpChild,
            hasTaxDocument: childDocs.some((child) => getChildType(child) === "DDP" || getChildType(child).includes("DDP")),
          };
          renderDocumentWorkflow(window.currentDocumentWorkflow);
        }

        if (isPaid || hasPaidChild) isDocLocked = true;
        if (loadedDocType === "CP" && hasPaidChild && lockWarning) {
          lockWarning.textContent = "Nadväzujúca zálohová faktúra je zaplatená. Cenovú ponuku môžete otvoriť a prezerať, jej obsah ani stav už nemožno upraviť – ani administrátorom.";
          lockWarning.style.display = "block";
        }

        if (isDocLocked) {
          const displayId = getDisplayId(id);
          const lockedStateNames = {
            ACCEPTED: "Schválená",
            ORDERED: "Objednaná",
            PARTIALLY_INVOICED: "Čiastočne vyfakturovaná",
            CONVERTED_TO_INVOICE: "Vyfakturovaná",
          };
          let lockReason = isRemoteStateLocked
            ? `(${lockedStateNames[rStatus]} – zamknuté)`
            : "(Zamknuté)";
          if (isRemoteInvoiceIssued) lockReason = "(Synchronizovaná faktúra – obsah uzamknutý)";
          if (isPaid) lockReason = "(Zaplatené - Zamknuté)";
          else if (hasPaidChild) lockReason = "(Nadväzujúci doklad je zaplatený - Zamknuté)";
          const pageTitle = document.getElementById("pageTitle");
          pageTitle.replaceChildren(document.createTextNode(`Editor: ${displayId} 🔒 `));
          const lockBadge = document.createElement("span");
          lockBadge.style.color = "#dc3545";
          lockBadge.style.fontSize = "14px";
          lockBadge.textContent = lockReason;
          pageTitle.appendChild(lockBadge);
          document.querySelector('button[onclick="saveQuotation(false)"]').style.display = "none";
          document.getElementById("saveCopyBtn").style.display = "none";
          document.querySelectorAll(".card input, .card select, .card textarea, .card button")
            .forEach((control) => { control.disabled = true; });
        } else {
          document.getElementById("saveCopyBtn").style.display = "inline-block";
        }

        document.getElementById("createZpBtn").style.display = "none";
        document.getElementById("createInvoiceBtn").style.display = "none";
        document.getElementById("createVfBtn").style.display = "none";
        document.getElementById("createDpBtn").style.display = "none";

        const statusSelectGroup = document.getElementById("cpStatusGroup");
        const statusSelect = document.getElementById("remoteStatusSelect");
        const invoiceStatusGroup = document.getElementById("invoiceStatusGroup");
        const invoiceStatusSelect = document.getElementById("invoiceStatusSelect");
        const recordAdvancePaymentBtn = document.getElementById("recordAdvancePaymentBtn");

        const dType = loadedDocType;
        if (dType === "PP") {
          document.getElementById("createDpBtn").style.display = "inline-block";
        }
        if (dType === "CP") {
          if (statusSelectGroup) statusSelectGroup.style.display = usesFakturujApi ? "block" : "none";
          if (invoiceStatusGroup) invoiceStatusGroup.style.display = "none";
          if (statusSelect) {
            let cpState = doc.remoteId ? remoteStatus : "CREATED";
            if (cpState === "CREATED" && doc.emailSentAt) cpState = "SENT";
            statusSelect.value = cpState;
            statusSelect.dataset.currentState = cpState;
            statusSelect.disabled = !doc.remoteId
              || (isRemoteStateLocked && !(rStatus === "ACCEPTED" && isAdmin))
              || (hasPaidChild && rStatus === "ACCEPTED");
            statusSelect.title = doc.remoteId
              ? cpState === "SENT" && remoteStatus !== "SENT"
                ? "Odoslanie zákazníkovi je zaznamenané lokálne; stav vo Fakturuj.si sa nezmenil."
                : "Stav cenovej ponuky vo Fakturuj.si."
              : "Cenová ponuka ešte nebola odoslaná do Fakturuj.si; jej stav zostáva Vytvorená.";
          }
          const cpStatusHelp = document.getElementById("cpStatusHelp");
          if (cpStatusHelp) {
            cpStatusHelp.innerHTML = doc.emailSentAt
              ? ""
              : doc.remoteId
                ? "Cenová ponuka je synchronizovaná. Po odoslaní zákazníkovi modré upozornenie zmizne."
                  + (doc.remoteNumber ? "" : "<br>Potom bude CP priradené nové poradové číslo podľa Fakturuj.si.")
                : "Stav CP zostáva Vytvorená, kým ju neodošlete do Fakturuj.si.<br>"
                  + "Potom bude CP priradené nové poradové číslo podľa Fakturuj.si.";
          }
          
          updateCpStatusVisuals();
          
          // OPRAVA: Zmena APPROVED na ACCEPTED a ODSTRÁNENIE podmienky !isDocLocked
          const isApproved = Boolean(doc.remoteId)
            && (remoteStatus === "ACCEPTED" || remoteStatus === "ORDERED");
          if ((!usesFakturujApi || isApproved) && !hasZpChild && !hasPpChild) {
            document.getElementById("createZpBtn").style.display = "inline-block";
            document.getElementById("createInvoiceBtn").style.display = "inline-block";
          }
        } else {
          if (statusSelectGroup) statusSelectGroup.style.display = "none";
          if (["ZP", "PP", "VF"].includes(dType)) {
            if (invoiceStatusGroup) invoiceStatusGroup.style.display = "block";
            const hasPendingAdvanceInvoiceChanges = doc.remoteChangesPending === true
              || doc.remoteChangesPending === "true";
            const createdStateLabel = doc.remoteId && !hasPendingAdvanceInvoiceChanges
              ? "Odoslaná do Fakturuj.si"
              : "Vytvorená";
            const states = dType === "ZP"
              ? [
                  ["CREATED", createdStateLabel],
                  ["SENT", "Odoslaná zákazníkovi"],
                  ["PAID", "Zaplatená"],
                  ["PARTIALLY_PAID", "Čiastočne zaplatená"],
                  ["NOT_PAID", "Nezaplatená"],
                  ["NOT_PAID_EXPIRED", "Nezaplatená po splatnosti"],
                  ["CANCELED", "Stornovaná"],
                  ["CONVERTED_TO_INVOICE", "Vyúčtovaná"],
                ]
              : [
                  ["CREATED", createdStateLabel],
                  ["SENT", "Odoslaná zákazníkovi"],
                  ["PAID", "Zaplatená"],
                  ["PARTIALLY_PAID", "Čiastočne zaplatená"],
                  ["NOT_PAID", "Nezaplatená"],
                  ["CANCELED", "Stornovaná"],
                ];
            let invoiceState = String(doc.remoteStatus || "CREATED").toUpperCase();
            if (invoiceState === "CREATED" && doc.emailSentAt) invoiceState = "SENT";
            if (dType === "ZP" && Number(doc.paidTotal) > 0
              && !["PAID", "PARTIALLY_PAID", "CANCELED", "CONVERTED_TO_INVOICE"].includes(invoiceState)) {
              invoiceState = Number(doc.remainingAmount) <= 0.001 ? "PAID" : "PARTIALLY_PAID";
            } else if (invoiceState === "CREATED" && isPaid) {
              invoiceState = "PAID";
            }
            if (!states.some(([state]) => state === invoiceState)) invoiceState = "CREATED";
            const hasRecordedAdvancePayments = dType === "ZP" && hasZpPayments;
            const canEditInvoiceStatus = !hasRecordedAdvancePayments
              && (["PP", "VF"].includes(dType) || ((!isManuallyLocked || Boolean(isAdmin))
                && (!isDocLocked || canAdminResetZpSent)));
            if (invoiceStatusSelect) {
              invoiceStatusSelect.replaceChildren(...states.map(([state, label]) => {
                const option = document.createElement("option");
                option.value = state;
                option.textContent = label;
                option.selected = state === invoiceState;
                return option;
              }));
              invoiceStatusSelect.dataset.currentState = invoiceState;
              invoiceStatusSelect.className = `status-select status-${invoiceState}`;
              invoiceStatusSelect.disabled = !canEditInvoiceStatus;
              const saveInvoiceStatusBtn = document.getElementById("saveInvoiceStatusBtn");
              if (saveInvoiceStatusBtn) {
                saveInvoiceStatusBtn.style.display = "none";
                saveInvoiceStatusBtn.disabled = !canEditInvoiceStatus;
              }
              invoiceStatusSelect.title = hasRecordedAdvancePayments
                ? "Zálohovú faktúru s evidovanou alebo vzdialene spárovanou platbou nemožno upraviť."
                : !canEditInvoiceStatus
                  ? "Stav nemožno meniť, pretože je doklad uzamknutý."
                : "";
            }
            if (recordAdvancePaymentBtn) {
              recordAdvancePaymentBtn.style.display = dType === "ZP" ? "inline-block" : "none";
              recordAdvancePaymentBtn.disabled = dType !== "ZP"
                || Number(doc.remainingAmount) <= 0.001
                || isPaid;
            }
            const invoiceStatusHelp = document.getElementById("invoiceStatusHelp");
            if (invoiceStatusHelp) {
              if (hasRecordedAdvancePayments) {
                invoiceStatusHelp.textContent = "Zálohová faktúra má zaevidovanú alebo vo Fakturuj.si spárovanú úhradu. Jej stav a obsah nemožno vrátiť ani upraviť.";
              } else if (doc.remoteTaxDocumentMayExist === true || doc.remoteTaxDocumentMayExist === "true") {
                invoiceStatusHelp.textContent = "Fakturuj.si mohlo vystaviť DDP k už synchronizovanej úhrade. Ďalšie úhrady zapisujte cez tlačidlo „Zaevidovať platbu“; aplikácia nevytvorí duplicitný lokálny doklad.";
              } else if (dType === "ZP" && doc.remoteId) {
                invoiceStatusHelp.textContent = "Priame nastavenie na „Zaplatená“ odošle dátum úhrady do Fakturuj.si. Podľa nastavenia firmy sa môže automaticky vystaviť DDP; táto automatika je dostupná iba platiteľom DPH. Nezaznamená lokálnu platbu.";
              } else if (dType === "ZP" && companyCanSendToFakturuj(doc.companyId)) {
                invoiceStatusHelp.textContent = "Zálohová faktúra ešte nie je odoslaná do Fakturuj.si. Najskôr ju odošlite tlačidlom „Odoslať do Fakturuj.si“, aby bolo dostupné XML pre zákazníka.";
              } else if (dType === "ZP") {
                invoiceStatusHelp.textContent = "Pri doklade bez API sa voľba „Zaplatená“ alebo „Čiastočne zaplatená“ zmení na evidenciu skutočnej platby a prípadné vystavenie lokálneho DDP.";
              } else if (doc.remoteId && ["PP", "VF"].includes(dType)) {
                invoiceStatusHelp.textContent = "Pri zmene na „Zaplatená“ sa do Fakturuj.si zaeviduje zostávajúca suma s dátumom, účtom a referenciou platby.";
              } else if (doc.remoteId) {
                invoiceStatusHelp.textContent = "Stav sa synchronizuje s Fakturuj.si. Priame nastavenie stavu úhrady nevytvorí záznam platby so sumou a dátumom.";
              } else {
                invoiceStatusHelp.textContent = "Stav sa ukladá lokálne. Nastavenie stavu úhrady samo osebe neeviduje platbu.";
              }
            }
            if (dType === "ZP" && invoiceState === "PAID" && !hasPpChild) {
              document.getElementById("createVfBtn").style.display = "inline-block";
            }
          } else if (invoiceStatusGroup) {
            invoiceStatusGroup.style.display = "none";
          }
        }
        const paymentHistory = document.getElementById("advancePaymentsHistory");
        const paymentHistoryList = document.getElementById("advancePaymentHistoryList");
        if (paymentHistory && paymentHistoryList) {
          paymentHistoryList.replaceChildren();
          const payments = dType === "ZP" && Array.isArray(doc.payments) ? doc.payments : [];
          paymentHistory.style.display = payments.length ? "block" : "none";
          const canIssuePaymentTaxDocument = isEditorVatPayer(doc.companySnapshot || {});
          payments.forEach((payment) => {
            const item = document.createElement("li");
            const date = payment.paymentDate
              ? new Date(`${payment.paymentDate}T00:00:00`).toLocaleDateString("sk-SK")
              : "Dátum neuvedený";
            const amount = Number(payment.amount).toFixed(2);
            const taxDocumentStatus = payment.taxDocumentNumber
              ? ` — DDP ${payment.taxDocumentNumber}`
              : doc.remoteId && canIssuePaymentTaxDocument
                ? " — DDP môže byť vystavený vo Fakturuj.si"
                : canIssuePaymentTaxDocument
                  ? " — bez DDP"
                  : "";
            item.textContent = `${date} — ${amount} €${taxDocumentStatus}`;
            if (canIssuePaymentTaxDocument && !payment.taxDocumentNumber && !doc.remoteId) {
              const issueButton = document.createElement("button");
              issueButton.type = "button";
              issueButton.className = "btn btn-small";
              issueButton.style.marginLeft = "8px";
              issueButton.textContent = "Vystaviť DDP";
              issueButton.addEventListener("click", () => {
                issueAdvancePaymentTaxDocument(payment.id, issueButton);
              });
              item.appendChild(issueButton);
            }
            paymentHistoryList.appendChild(item);
          });
        }

        if (dType === "DDP" || (usesFakturujApi && (dType === "CP" || dType === "ZP" || dType === "PP" || dType === "VF" || dType === "DP"))) {
          document.getElementById("downloadUblBtn").style.display = "inline-block";
        } else {
          document.getElementById("downloadUblBtn").style.display = "none";
        }
        
        const companySettings = appSettings.perCompany?.[String(doc.companyId)] || {};
        const hasSmtpConfig = Boolean(
          (companySettings.smtpHost && companySettings.smtpUser && companySettings.smtpPass)
          || (companySettings.accountantSmtpHost
            && companySettings.accountantSmtpUser
            && companySettings.accountantSmtpPass),
        );
        const sendEmailBtn = document.getElementById("sendEmailBtn");
        sendEmailBtn.style.display = "inline-block";
        if (isRemoteInvoiceIssued) sendEmailBtn.disabled = false;
        const retryXmlEmailBtn = document.getElementById("retryXmlEmailBtn");
        retryXmlEmailBtn.style.display = dType === "PP" && doc.xmlDeliveryStatus === "pending"
          ? "inline-block"
          : "none";
        retryXmlEmailBtn.disabled = !hasSmtpConfig;
        retryXmlEmailBtn.title = hasSmtpConfig
          ? "Znovu načítať XML z Fakturuj.si a odoslať ho zákazníkovi."
          : "Najprv nastavte SMTP v Nastaveniach, aby bolo možné XML odoslať.";
        if (isRemoteInvoiceIssued) retryXmlEmailBtn.disabled = !hasSmtpConfig;
        const printDocumentBtn = document.getElementById("printDocumentBtn");
        if (isRemoteInvoiceIssued && printDocumentBtn) printDocumentBtn.disabled = false;

        if (usesFakturujApi && (dType === "CP" || dType === "ZP" || dType === "PP" || dType === "VF" || dType === "DP" || dType === "DDP")) {
          const btnPush = document.getElementById("pushToFakturujBtn");
          const isAdmin = Number(sessionStorage.getItem("adminUnlockedUntil")) > Date.now()
            || (currentUserSession && currentUserSession.isAdmin);
          const parentInvoice = dType === "DP"
            ? allDocsForCheck.find((candidate) => (
              `${candidate.companyId}_${candidate.number}` === String(doc.parentDocument || "")
            ))
            : null;
          if (dType === "DP") {
            doc.parentInvoiceRemoteId = parentInvoice?.remoteId || null;
          }
          btnPush.style.display = "inline-block";
          if (dType === "DDP") {
            btnPush.style.display = "none";
            window.isDocumentAlreadySent = Boolean(doc.remoteId);
          } else if (dType === "DP") {
            window.isDocumentAlreadySent = Boolean(doc.remoteId);
            btnPush.innerHTML = doc.remoteId
              ? "✅ Dobropis je vytvorený vo Fakturuj.si"
              : "🚀 Synchronizovať dobropis s Fakturuj.si";
            btnPush.disabled = Boolean(doc.remoteId) || !doc.parentInvoiceRemoteId;
            btnPush.style.opacity = btnPush.disabled ? "0.5" : "1";
            btnPush.title = doc.remoteId
              ? "Dobropis už bol vytvorený vo Fakturuj.si."
              : doc.parentInvoiceRemoteId
                ? "Vytvoriť dobropis vo Fakturuj.si podľa tohto lokálneho dokladu."
                : "Najskôr synchronizujte pôvodnú faktúru s Fakturuj.si.";
          } else if (doc.remoteId && dType === "CP") {
              const changesPending = doc.remoteChangesPending === true
                || doc.remoteChangesPending === "true";
              window.remoteChangesPending = changesPending;
              const canSendChanges = changesPending && !window.isRemoteQuotationStateLocked;
              btnPush.innerHTML = window.isRemoteQuotationStateLocked
                ? "🔒 Zmeny zablokované"
                : changesPending
                ? "🔄 Odoslať zmeny do Fakturuj.si"
                : "🚀 Odoslať do Fakturuj.si";
              window.isDocumentAlreadySent = true;
              btnPush.disabled = !canSendChanges;
              btnPush.style.opacity = canSendChanges ? "1" : "0.5";
              btnPush.title = window.isRemoteQuotationStateLocked
                ? "Schválenú ani už fakturovanú ponuku nemožno meniť vo Fakturuj.si."
                : changesPending
                ? "Odoslať uložené zmeny do Fakturuj.si."
                : "Cenová ponuka je synchronizovaná.";
          } else if (doc.remoteId && dType === "ZP") {
              const changesPending = doc.remoteChangesPending === true
                || doc.remoteChangesPending === "true";
              const hasRemotePayments = doc.remotePaymentsReceived === true
                || Number(doc.remotePaymentCount) > 0
                || Number(doc.remotePaidTotal) > 0
                || Number(doc.paidTotal) > 0;
              const canUpdateAdvanceInvoice = Boolean(isAdmin)
                && changesPending
                && String(doc.remoteStatus || "").toUpperCase() === "CREATED"
                && doc.remotePaymentStatusVerified === true
                && !hasRemotePayments;
              window.remoteChangesPending = changesPending;
              window.isDocumentAlreadySent = true;
              btnPush.innerHTML = changesPending
                ? "🔄 Odoslať aktualizované údaje do Fakturuj.si"
                : "🚀 Odoslať do Fakturuj.si";
              btnPush.disabled = !canUpdateAdvanceInvoice;
              btnPush.style.opacity = canUpdateAdvanceInvoice ? "1" : "0.5";
              btnPush.title = canUpdateAdvanceInvoice
                ? "Aktualizovať existujúcu zálohovú faktúru s jej pôvodným číslom."
                : changesPending
                  ? "Aktualizovať môže Administrátor, iba ak Fakturuj.si potvrdí, že nebola prijatá platba."
                  : "Zálohová faktúra je už vytvorená vo Fakturuj.si.";
          } else if (doc.remoteId) {
              btnPush.innerHTML = "🚀 Odoslať do Fakturuj.si";
              window.isDocumentAlreadySent = true; // Uložíme si stav pre kontrolu pri kliknutí
              
              if (!isAdmin) {
                  btnPush.disabled = true;
                  btnPush.style.opacity = "0.5";
                  btnPush.title = "Tento dokument už bol odoslaný do Fakturuj.si.";
              } else {
                  btnPush.disabled = false;
                  btnPush.style.opacity = "1";
                  btnPush.title = "Odoslať znova (Admin).";
              }
          } else {
              btnPush.innerHTML = window.isRemoteQuotationStateLocked
                ? "🔒 Zmeny zablokované"
                : "🚀 Odoslať do Fakturuj.si";
              window.isDocumentAlreadySent = false;
              btnPush.disabled = window.isRemoteQuotationStateLocked;
              btnPush.style.opacity = window.isRemoteQuotationStateLocked ? "0.5" : "1";
              btnPush.title = window.isRemoteQuotationStateLocked
                ? "Schválenú ani už fakturovanú ponuku nemožno odoslať."
                : "Odoslať do Fakturuj.si.";
          }
          
        } else {
          document.getElementById("pushToFakturujBtn").style.display = "none";
          document.getElementById("pushToFakturujBtn").innerHTML = "🚀 Odoslať do Fakturuj.si";
          window.isDocumentAlreadySent = Boolean(doc.remoteId);
        }

        highlightNextDocumentStep(doc, dType, usesFakturujApi);
      } else {
        isDocLocked = false;
        document.getElementById("saveCopyBtn").style.display = "none";
        document.getElementById("createZpBtn").style.display = "none";
        document.getElementById("createInvoiceBtn").style.display = "none";
        document.getElementById("createVfBtn").style.display = "none";
        document.getElementById("createDpBtn").style.display = "none";
        
        const invoiceStatusGroup = document.getElementById("invoiceStatusGroup");
        if (invoiceStatusGroup) invoiceStatusGroup.style.display = "none";
      }

      document.getElementById("companySelect").value = doc.companyId || "";
      setActiveCompany(doc.companyId);
      loadSklad(doc.companyId);
      document.getElementById("clientSelect").value = doc.clientId || "";
      document.getElementById("showFinalRecipient").checked = doc.showFinalRecipient === true || doc.showFinalRecipient === "true";
      if (!asInvoice) {
        document.getElementById("jobName").value = doc.jobName || "";
        document.getElementById("pbsReportNumber").value = doc.pbsReportNumber || "";
      }
      updatePreviewsFromData();

      if (doc.issueDate) document.getElementById("issueDate").value = doc.issueDate;
      if (doc.deliveryDate) document.getElementById("deliveryDate").value = doc.deliveryDate;
      if (!asInvoice && doc.validUntil) document.getElementById("validUntil").value = doc.validUntil;
      if (asInvoice) setDefaultDates(doc.companyId, docType);

      document.getElementById("itemsBody").innerHTML = "";
      let items = [];
      if (doc.items && doc.items.item) {
        items = doc.items.item;
        if (!Array.isArray(items)) items = [items];
      }
      if (items.length === 0) addRow();
      else {
        items.forEach((item) => {
          const tr = document.createElement("tr");
          if (item.isGrouped) tr.classList.add("grouped-row");
          if (item.originalItems) {
            if (typeof item.originalItems === "object") tr.dataset.originalItems = JSON.stringify(item.originalItems);
            else tr.dataset.originalItems = item.originalItems;
          }
          const isGrouped = item.isGrouped ? "disabled" : "";
          const isReadOnly = item.isGrouped || isDocLocked ? "readonly" : "";
          const isSelectDisabled = item.isGrouped || isDocLocked ? "disabled" : "";
          tr.innerHTML = `
                    <td><input type="checkbox" class="select-item" ${isGrouped || isDocLocked ? "disabled" : ""}></td>
                    <td><input type="text" class="item-code" value="${escapeHtml(item.code || "")}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
                    <td><input type="text" class="item-desc" value="${escapeHtml(item.description || "")}" oninput="handleItemSearch(this)" autocomplete="off" ${isReadOnly}></td>
                    <td><input type="number" value="${escapeHtml(item.quantity)}" min="${docType === "DP" ? "0.01" : "1"}" step="${docType === "DP" ? "0.01" : "1"}" class="item-qty" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td><input type="text" value="${escapeHtml(item.unit)}" class="item-unit" ${isReadOnly}></td>
                    <td><input type="number" value="${escapeHtml(item.price)}" step="0.01" min="0" class="item-price" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td><input type="number" value="${escapeHtml(item.discount)}" min="0" max="100" class="item-discount" onchange="calculateTotals()" ${isReadOnly}></td>
                    <td class="vat-column"><select class="item-vat" onchange="calculateTotals()" ${isSelectDisabled}>${getVatRateOptions(item.vat)}</select></td>
                    <td class="item-total" style="font-weight: bold;">${escapeHtml(item.total)}</td>
                    <td class="item-actions">${item.isGrouped ? `<button class="btn btn-primary" type="button" title="Zobraziť skryté položky" onclick="toggleGroupedDetails(this)">+</button>` : ""}${isDocLocked ? "" : `<button class="btn btn-secondary" type="button" style="background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals()">X</button>`}${item.isGrouped && !isDocLocked ? `<button class="btn btn-primary" type="button" title="Rozbaliť na samostatné položky" onclick="ungroupRow(this)">↺</button>` : ""}</td>
                `;
          document.getElementById("itemsBody").appendChild(tr);
        });
      }
      if (isDocLocked) {
        document.getElementById("selectAll").disabled = true;
        document.querySelector('button[onclick="addRow()"]').disabled = true;
        document.querySelector('button[onclick="groupSelected()"]').disabled = true;
      }
      setTimeout(calculateTotals, 50);
      const nextStep = new URLSearchParams(window.location.search).get("nextStep");
      if (!asInvoice && (nextStep === "send" || (nextStep === "fakturuj" && needsAdvanceInvoiceSync))) {
        const url = new URL(window.location.href);
        url.searchParams.delete("nextStep");
        window.history.replaceState(null, "", url.toString());
        window.setTimeout(() => {
          openEmailModal();
          if (nextStep === "fakturuj") {
            window.setTimeout(() => document.getElementById("pushToFakturujBtn")?.focus(), 0);
          }
        }, 75);
      }
    })
    .catch((err) => {
      console.error(err);
      alert("Chyba pri načítavaní dokumentu.");
    });
}

function loadDraft(defaultCompanyId = "") {
  updateDocumentReferenceFields();
  let prefix = "draft_cp_";
  if (docType === "ZP") prefix = "draft_zp_";
  else if (docType === "PP" || docType === "VF") prefix = "draft_pp_";

  const draftStr = localStorage.getItem(prefix + currentDraftNum);
  if (!draftStr) {
    addRow(); addRow(); addRow();
    if (defaultCompanyId) {
      document.getElementById("companySelect").value = defaultCompanyId;
      setActiveCompany(defaultCompanyId);
      loadSklad(defaultCompanyId);
      if (typeof filterClientsForCompany === "function") filterClientsForCompany(defaultCompanyId);
    }
    updatePreviewsFromData();
    saveDraft();
    return;
  }
  const draft = JSON.parse(draftStr);
  const companyId = draft.companyId || defaultCompanyId;
  document.getElementById("companySelect").value = companyId;
  setActiveCompany(companyId);
  loadSklad(companyId);
  document.getElementById("clientSelect").value = draft.clientId || "";
  
  if (typeof filterClientsForCompany === "function") filterClientsForCompany(draft.companyId || defaultCompanyId);

  if (draft.issueDate) document.getElementById("issueDate").value = draft.issueDate;
  if (draft.deliveryDate) document.getElementById("deliveryDate").value = draft.deliveryDate;
  if (draft.validUntil) document.getElementById("validUntil").value = draft.validUntil;
  document.getElementById("jobName").value = draft.jobName || "";
  document.getElementById("pbsReportNumber").value = draft.pbsReportNumber || "";
  
  document.getElementById("showFinalRecipient").checked = draft.showFinalRecipient === true;

  if (document.getElementById("remoteStatusSelect")) {
      document.getElementById("remoteStatusSelect").value = draft.remoteStatus || "CREATED";
  }

  updatePreviewsFromData();
  document.getElementById("itemsBody").innerHTML = "";
  if (draft.items) {
      draft.items.forEach((item) => {
        const tr = document.createElement("tr");
        if (item.isGrouped) tr.classList.add("grouped-row");
        if (item.originalItems) {
          tr.dataset.originalItems = typeof item.originalItems === "object"
            ? JSON.stringify(item.originalItems)
            : item.originalItems;
        }
        const isGrouped = item.isGrouped ? "disabled" : "";
        const isReadOnly = item.isGrouped ? "readonly" : "";
        tr.innerHTML = `
              <td><input type="checkbox" class="select-item" ${isGrouped}></td>
              <td><input type="text" class="item-code" value="${escapeHtml(item.code || "")}" readonly style="background-color: #f8f9fa; border: none; padding: 5px;"></td>
              <td><input type="text" class="item-desc" value="${escapeHtml(item.desc || '')}" oninput="handleItemSearch(this); saveDraft();" autocomplete="off" ${isReadOnly}></td>
              <td><input type="number" value="${escapeHtml(item.qty || 1)}" min="1" class="item-qty" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td><input type="text" value="${escapeHtml(item.unit || 'ks')}" class="item-unit" onchange="saveDraft();" ${isReadOnly}></td>
              <td><input type="number" value="${escapeHtml(item.price || 0)}" step="0.01" min="0" class="item-price" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td><input type="number" value="${escapeHtml(item.discount || 0)}" min="0" max="100" class="item-discount" onchange="calculateTotals(); saveDraft();" ${isReadOnly}></td>
              <td class="vat-column"><select class="item-vat" onchange="calculateTotals(); saveDraft();" ${isGrouped}>${getVatRateOptions(item.vat)}</select></td>
              <td class="item-total" style="font-weight: bold;">0.00 €</td>
              <td class="item-actions">${item.isGrouped ? `<button class="btn btn-primary" type="button" title="Zobraziť skryté položky" onclick="toggleGroupedDetails(this)">+</button>` : ""}<button class="btn btn-secondary" type="button" style="background: #dc3545; border: none;" onclick="this.closest('tr').remove(); calculateTotals(); saveDraft();">X</button>${item.isGrouped ? `<button class="btn btn-primary" type="button" title="Rozbaliť na samostatné položky" onclick="ungroupRow(this); saveDraft();">↺</button>` : ""}</td>
          `;
        document.getElementById("itemsBody").appendChild(tr);
      });
  }
  calculateTotals();
}

function saveDraft() {
  if (currentSavedId) return;
  if (!currentDraftNum || currentDraftNum === "null" || currentDraftNum === "undefined" || currentDraftNum === "NaN") return;

  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const issueDate = document.getElementById("issueDate").value;
  const deliveryDate = document.getElementById("deliveryDate").value;
  const validUntil = document.getElementById("validUntil").value;
  const showFinalRecipient = document.getElementById("showFinalRecipient").checked;
  const jobName = document.getElementById("jobName").value;
  const pbsReportNumber = document.getElementById("pbsReportNumber").value;
  
  const remoteStatusSelect = document.getElementById("remoteStatusSelect");
  const remoteStatus = docType === "DP"
    ? "OPEN"
    : (remoteStatusSelect && docType === "CP") ? remoteStatusSelect.value : "CREATED";

  const rows = document.querySelectorAll("#itemsBody tr");
  const items = [];
  rows.forEach((row) => {
    items.push({
      code: row.querySelector(".item-code").value,
      desc: row.querySelector(".item-desc").value,
      qty: row.querySelector(".item-qty").value,
      unit: row.querySelector(".item-unit").value,
      price: row.querySelector(".item-price").value,
      discount: row.querySelector(".item-discount").value,
      vat: row.querySelector(".item-vat").value,
      isGrouped: row.classList.contains("grouped-row"),
      originalItems: row.dataset.originalItems || null,
    });
  });
  const draft = {
    companyId, clientId, issueDate, deliveryDate, validUntil, items, showFinalRecipient, remoteStatus,
    jobName: docType === "CP" ? jobName : "",
    pbsReportNumber: ["ZP", "PP", "VF"].includes(docType) ? pbsReportNumber : "",
  };

  const { prefix, counterKey: nextCounterKey } = getDraftSeries(docType);

  try {
    localStorage.setItem(prefix + currentDraftNum, JSON.stringify(draft));
  } catch (error) {
    console.error(`Nepodarilo sa uložiť rozpracovaný doklad ${currentDraftNum}.`, error);
    const msg = document.getElementById("autosaveMsg");
    if (msg) {
      msg.textContent = "Koncept sa neuložil";
      msg.style.color = "#dc3545";
      msg.style.display = "inline";
      msg.title = "Prehliadač nedokázal uložiť koncept do lokálneho úložiska.";
    }
    return;
  }

  let nextNum = parseInt(localStorage.getItem(nextCounterKey) || "1");
  if (isNaN(nextNum)) nextNum = 1;
  if (parseInt(currentDraftNum) >= nextNum) {
    try {
      localStorage.setItem(nextCounterKey, parseInt(currentDraftNum) + 1);
    } catch (error) {
      console.warn("Koncept sa uložil, ale číselník konceptov sa nepodarilo aktualizovať.", error);
    }
  }

  const msg = document.getElementById("autosaveMsg");
  if (msg) {
    msg.textContent = "Uložené";
    msg.style.color = "";
    msg.title = "";
    msg.style.display = "inline";
    setTimeout(() => (msg.style.display = "none"), 2000);
  }
  if (typeof renderGlobalDrafts === "function") renderGlobalDrafts();
}

async function saveQuotation(isCopy = false) {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  if (!companyId || !clientId) {
    alert("Prosím, vyberte dodávateľa aj odberateľa.");
    return;
  }
  if (currentSavedId && !isCopy) {
    if (!confirm(`Pozor, dokument bol editovaný.\nPrepíšete pôvodnú verziu. Pokračovať?`)) return;
  }

  const items = [];
  let hasGroupedItems = false;
  document.querySelectorAll("#itemsBody tr").forEach((row) => {
    const desc = row.querySelector(".item-desc").value;
    if (!desc) return;
    const itemData = {
      code: row.querySelector(".item-code").value,
      description: desc,
      quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value,
      price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0,
      vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    };
    if (row.classList.contains("grouped-row")) {
      hasGroupedItems = true;
      itemData.isGrouped = true;
      itemData.originalItems = row.dataset.originalItems;
    }
    items.push(itemData);
  });
  if (items.length === 0) { alert("Pridajte aspoň jednu položku."); return; }

  const cSnapshot = getDocumentCompanySnapshot(
    allCompanies.find((c) => String(c.id) === String(companyId)),
  );
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));
  const remoteStatusSelect = document.getElementById("remoteStatusSelect");
  const remoteStatus = docType === "DP"
    ? "OPEN"
    : (remoteStatusSelect && docType === "CP") ? remoteStatusSelect.value : "CREATED";

  const documentData = {
    issueDate: document.getElementById("issueDate").value,
    deliveryDate: document.getElementById("deliveryDate").value,
    validUntil: document.getElementById("validUntil").value,
    companyId, clientId, hasGroupedItems,
    parentDocument: parentZpDocument || parentDpDocument || null,
    showFinalRecipient: document.getElementById("showFinalRecipient").checked,
    jobName: docType === "CP" ? document.getElementById("jobName").value : undefined,
    pbsReportNumber: ["ZP", "PP", "VF"].includes(docType)
      ? document.getElementById("pbsReportNumber").value
      : undefined,
    companySnapshot: cSnapshot,
    clientSnapshot: clSnapshot,
    items: { item: items },
    summary: {
      subtotal: document.getElementById("subtotal").textContent,
      discountTotal: document.getElementById("discountTotal").textContent,
      vatTotal: document.getElementById("vatTotal").textContent,
      grandTotal: document.getElementById("grandTotal").textContent,
      advancePayment: docType !== "ZP" && advancePaymentAmount > 0
        ? advancePaymentAmount.toFixed(2) + " €"
        : null,
      advanceRequested: docType === "ZP" ? advanceRequestedAmount.toFixed(2) + " €" : null,
    },
    remoteStatus: remoteStatus
  };

  if (currentSavedId && !isCopy) {
    documentData.documentNumber = currentSavedId;
  } else if (!currentSavedId && docType === "VF" && advancePaymentAmount > 0) {
    const grandTotalStr = document.getElementById("grandTotal").textContent;
    const finalToPay = parseFloat(grandTotalStr.replace(" €", "").replace(",", ".")) || 0;
    if (finalToPay === 0) documentData.isPaid = true;
  }

  try {
    const response = await fetch("/api/save-document", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: docType,
        data: documentData,
      }),
    });
    const result = await response.json();
    if (result.success) {
      if (!currentSavedId && currentDraftNum) {
        let prefix = "draft_cp_";
        if (docType === "ZP") prefix = "draft_zp_";
        else if (docType === "PP" || docType === "VF") prefix = "draft_pp_";
        localStorage.removeItem(prefix + currentDraftNum);
      }

      if (result.updated) alert(`Zmeny uložené do: ${getDisplayId(result.documentNumber)}`);
      else alert(`Nový dokument bol uložený!\nČíslo: ${getDisplayId(result.documentNumber)}`);

      window.location.href = `/quotation.html?id=${encodeURIComponent(result.documentNumber)}`;
    } else alert("Chyba: " + result.error);
  } catch (err) {
    alert("Chyba pri komunikácii so serverom.");
  }
}

// quotation_api.js
// ... (loadSklad, loadSavedDocument, loadDraft, saveDraft, saveQuotation, createInvoiceFromCP, createSettlementInvoice zostávajú rovnaké)

function collectEditorItems() {
  const items = [];
  for (const row of document.querySelectorAll("#itemsBody tr")) {
    const description = row.querySelector(".item-desc").value;
    if (!description) continue;

    const item = {
      code: row.querySelector(".item-code").value,
      description,
      quantity: parseFloat(row.querySelector(".item-qty").value) || 0,
      unit: row.querySelector(".item-unit").value,
      price: parseFloat(row.querySelector(".item-price").value) || 0,
      discount: parseFloat(row.querySelector(".item-discount").value) || 0,
      vat: parseFloat(row.querySelector(".item-vat").value) || 0,
      total: row.querySelector(".item-total").textContent,
    };
    if (row.classList.contains("grouped-row")) {
      item.isGrouped = true;
      try {
        item.originalItems = JSON.stringify(parseOriginalGroupedItems(row.dataset.originalItems));
      } catch (error) {
        alert(error.message);
        return null;
      }
    }
    items.push(item);
  }
  return items;
}

async function createAdvanceInvoice() {
  const amountStr = prompt("Zadajte sumu zálohy v EUR (napr. 200,00):");
  if (!amountStr) return;
  const amount = Math.round(parseCurrencyAmount(amountStr) * 100) / 100;
  const quotationTotal = parseCurrencyAmount(document.getElementById("grandTotal").textContent);
  if (amount <= 0) {
    alert("Suma zálohy musí byť vyššia ako 0 €.");
    return;
  }
  if (amount > quotationTotal + 0.001) {
    alert(`Suma zálohy nesmie presiahnuť cenu ponuky (${quotationTotal.toFixed(2)} €).`);
    return;
  }

  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = getDocumentCompanySnapshot(
    allCompanies.find((c) => String(c.id) === String(companyId)),
  );
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  const items = collectEditorItems();
  if (!items) return;
  const issueDateStr = formatDateInput(new Date());
  const validUntilStr = getDefaultValidUntil(issueDateStr, companyId, "ZP");

  const documentData = {
    issueDate: issueDateStr,
    deliveryDate: issueDateStr,
    validUntil: validUntilStr,
    companyId, clientId,
    parentDocument: currentSavedId,
    companySnapshot: cSnapshot,
    clientSnapshot: clSnapshot,
    items: { item: items },
    summary: {
      subtotal: document.getElementById("subtotal").textContent,
      discountTotal: document.getElementById("discountTotal").textContent,
      vatTotal: document.getElementById("vatTotal").textContent,
      grandTotal: amount.toFixed(2) + " €",
      advanceRequested: amount.toFixed(2) + " €",
    },
  };
  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "ZP", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      const needsFakturujSync = companyCanSendToFakturuj(companyId);
      alert(`Zálohová faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`
        + (needsFakturujSync
          ? "\n\nĎalší krok: odošlite ju do Fakturuj.si, aby bolo dostupné XML pre zákazníka."
          : ""));
      const nextStep = needsFakturujSync ? "&nextStep=fakturuj" : "";
      window.location.href = `/quotation.html?id=${encodeURIComponent(result.documentNumber)}${nextStep}`;
    }
  } catch (err) { alert("Chyba pri vytváraní ZP."); }
}

async function createInvoiceFromCP() {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = getDocumentCompanySnapshot(
    allCompanies.find((c) => String(c.id) === String(companyId)),
  );
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  const items = collectEditorItems();
  if (!items) return;
  const issueDateStr = formatDateInput(new Date());

  const documentData = {
    issueDate: issueDateStr,
    deliveryDate: issueDateStr,
    validUntil: getDefaultValidUntil(issueDateStr, companyId, "PP"),
    companyId, clientId,
    parentDocument: currentSavedId,
    companySnapshot: cSnapshot, clientSnapshot: clSnapshot,
    items: { item: items },
    summary: { subtotal: document.getElementById("subtotal").textContent, discountTotal: document.getElementById("discountTotal").textContent, vatTotal: document.getElementById("vatTotal").textContent, grandTotal: document.getElementById("grandTotal").textContent },
  };

  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "PP", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      alert(`Faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`);
      window.location.href = `/quotation.html?id=${encodeURIComponent(result.documentNumber)}`;
    }
  } catch (err) { alert("Chyba pri vytváraní faktúry."); }
}

async function createSettlementInvoice() {
  const companyId = document.getElementById("companySelect").value;
  const clientId = document.getElementById("clientSelect").value;
  const cSnapshot = getDocumentCompanySnapshot(
    allCompanies.find((c) => String(c.id) === String(companyId)),
  );
  const clSnapshot = allClients.find((c) => String(c.id) === String(clientId));

  const items = collectEditorItems();
  if (!items) return;

  const grossTotal = parseCurrencyAmount(document.getElementById("subtotal").textContent)
    + parseCurrencyAmount(document.getElementById("vatTotal").textContent);
  const finalToPay = Math.max(0, grossTotal - advancePaymentAmount);
  const finalToPayStr = finalToPay.toFixed(2) + " €";
  const issueDateStr = formatDateInput(new Date());
  
  const isFullyPaid = finalToPay <= 0.001;
  if (!isFullyPaid) {
    alert(`Zostáva doplatiť: ${finalToPayStr}`);
  }

  const documentData = {
    issueDate: issueDateStr,
    deliveryDate: issueDateStr,
    validUntil: getDefaultValidUntil(issueDateStr, companyId, "VF"),
    companyId, clientId,
    parentDocument: currentSavedId,
    pbsReportNumber: document.getElementById("pbsReportNumber").value,
    companySnapshot: cSnapshot, clientSnapshot: clSnapshot,
    items: { item: items },
    summary: { 
        subtotal: document.getElementById("subtotal").textContent, 
        discountTotal: document.getElementById("discountTotal").textContent, 
        vatTotal: document.getElementById("vatTotal").textContent, 
        grandTotal: finalToPayStr,
        advancePayment: advancePaymentAmount > 0 ? advancePaymentAmount.toFixed(2) + " €" : null
    },
    isPaid: isFullyPaid // Ak je doplatok 0, automaticky označíme ako zaplatené
  };

  try {
    const response = await fetch("/api/save-document", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "VF", data: documentData }),
    });
    const result = await response.json();
    if (result.success) {
      alert(`Vyúčtovacia faktúra bola vytvorená: ${getDisplayId(result.documentNumber)}`);
      window.location.href = `/quotation.html?id=${encodeURIComponent(result.documentNumber)}`;
    }
  } catch (err) { alert("Chyba pri vytváraní vyúčtovacej faktúry."); }
}
function getLocalDateInputValue() {
    const now = new Date();
    const offsetDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return offsetDate.toISOString().slice(0, 10);
}

function openRemoteInvoicePaymentDialog(previousState) {
    const dialog = document.getElementById("remoteInvoicePaymentDialog");
    const fields = document.getElementById("remoteInvoicePaymentFields");
    const dateInput = document.getElementById("remoteInvoicePaymentDate");
    const methodSelect = document.getElementById("remoteInvoicePaymentMethod");
    const bankAccountInput = document.getElementById("remoteInvoicePaymentBankAccount");
    const referenceInput = document.getElementById("remoteInvoicePaymentReference");
    const isAdvanceInvoice = docType === "ZP";

    dialog.dataset.previousState = previousState;
    dialog.dataset.idempotencyKey = `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    dateInput.value = getLocalDateInputValue();
    fields.style.display = isAdvanceInvoice ? "none" : "block";
    document.getElementById("remoteInvoicePaymentTitle").textContent = isAdvanceInvoice
      ? "Dátum úhrady zálohovej faktúry"
      : "Zaevidovať úhradu vyúčtovacej faktúry";
    document.getElementById("remoteInvoicePaymentDescription").textContent = isAdvanceInvoice
      ? "Dátum sa odošle do Fakturuj.si spolu so stavom „Zaplatená“. Fakturuj.si môže podľa nastavenia firmy automaticky vystaviť daňový doklad k prijatej platbe."
      : "Do Fakturuj.si sa zaeviduje zostávajúca suma faktúry ako prijatá platba.";
    methodSelect.value = "BANK_TRANSFER";
    bankAccountInput.value = currentCompanySnapshot?.iban || "";
    referenceInput.value = "";
    updateRemotePaymentFields();
    dialog.showModal();
}

function updateRemotePaymentFields() {
    const method = document.getElementById("remoteInvoicePaymentMethod")?.value;
    const bankRow = document.getElementById("remoteInvoicePaymentBankRow");
    const fields = document.getElementById("remoteInvoicePaymentFields");
    const bankAccountInput = document.getElementById("remoteInvoicePaymentBankAccount");
    const isBankTransfer = method === "BANK_TRANSFER" && fields?.style.display !== "none";
    if (bankRow) bankRow.style.display = isBankTransfer ? "block" : "none";
    if (bankAccountInput) bankAccountInput.required = isBankTransfer;
}

function cancelRemoteInvoicePayment() {
    const dialog = document.getElementById("remoteInvoicePaymentDialog");
    const select = document.getElementById("invoiceStatusSelect");
    const previousState = dialog.dataset.previousState;
    dialog.close();
    if (select && previousState) {
        select.value = previousState;
        updateInvoiceStatus(previousState, select);
    }
}

async function submitRemoteInvoicePayment(event) {
    event.preventDefault();
    const dialog = document.getElementById("remoteInvoicePaymentDialog");
    const submitButton = document.getElementById("remoteInvoicePaymentSubmit");
    const date = document.getElementById("remoteInvoicePaymentDate").value;
    const paidAt = Date.parse(`${date}T00:00:00.000Z`);
    if (!Number.isSafeInteger(paidAt) || paidAt < 946684800000) {
        alert("Zadajte platný dátum úhrady.");
        return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Synchronizujem...";
    if (docType === "ZP") {
        if (await updateRemoteStatus("PAID", { paidAt })) {
            dialog.close();
            window.location.reload();
            return;
        }
        submitButton.disabled = false;
        submitButton.textContent = "Potvrdiť a synchronizovať";
        return;
    }

    try {
        const paymentMethod = document.getElementById("remoteInvoicePaymentMethod").value;
        const bankAccountIban = document.getElementById("remoteInvoicePaymentBankAccount").value.trim();
        const reference = document.getElementById("remoteInvoicePaymentReference").value.trim();
        const response = await fetch(`/api/documents/${encodeURIComponent(currentSavedId)}/payment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                date,
                paymentMethod,
                bankAccountIban,
                reference,
                idempotencyKey: dialog.dataset.idempotencyKey,
            }),
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.error || "Server neodpovedal úspešne.");
        }
        dialog.close();
        window.location.reload();
    } catch (error) {
        alert(`Platbu sa nepodarilo synchronizovať: ${error.message}`);
        submitButton.disabled = false;
        submitButton.textContent = "Potvrdiť a synchronizovať";
    }
}

async function updateRemoteStatus(newState, options = {}) {
    try {
        const res = await fetch(`/api/documents/${encodeURIComponent(currentSavedId)}/state`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              state: newState,
              ...(Number.isSafeInteger(options.paidAt) ? { paidAt: options.paidAt } : {}),
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          alert("Chyba pri zmene stavu: " + (data.error || "Server neodpovedal úspešne."));
          return false;
        }
        return true;
    } catch (err) {
        alert("Chyba pri komunikácii so serverom.");
        return false;
    }
}

async function markDocumentSentToCustomerLocally() {
    try {
        const response = await fetch(
            `/api/documents/${encodeURIComponent(currentSavedId)}/mark-sent-to-customer`,
            { method: "POST" },
        );
        const data = await response.json();
        if (!response.ok || !data.success) {
            alert("Chyba pri zmene stavu: " + (data.error || "Server neodpovedal úspešne."));
            return false;
        }
        window.currentDocumentEmailSentAt = true;
        if (window.currentDocumentWorkflow) {
            window.currentDocumentWorkflow.emailSentAt = data.emailSentAt;
            window.currentDocumentWorkflow.customerDeliveryMethod = "manual";
        }
        return true;
    } catch (error) {
        alert("Chyba pri komunikácii so serverom.");
        return false;
    }
}

async function updateQuotationStatus(select) {
    if (!currentSavedId) {
        saveDraft();
        return;
    }

    const previousState = select.dataset.currentState || select.value;
    const newState = select.value;
    if (newState === previousState) return;

    const saveButton = document.getElementById("saveQuotationBtn");
    const wasDisabled = select.disabled;
    select.disabled = true;
    if (saveButton) saveButton.disabled = true;

    if (newState === "SENT") {
        if (await markDocumentSentToCustomerLocally()) {
            window.location.reload();
            return;
        }
        select.value = previousState;
        select.disabled = wasDisabled;
        if (saveButton) saveButton.disabled = false;
        updateCpStatusVisuals();
        return;
    }

    if (await updateRemoteStatus(newState)) {
        select.dataset.currentState = newState;
        window.location.reload();
        return;
    }

    select.value = previousState;
    select.disabled = wasDisabled;
    if (saveButton) saveButton.disabled = false;
    updateCpStatusVisuals();
}

function confirmInvoiceStateChange(docType, hasRemoteId, previousState, newState) {
    if (!hasRemoteId) return true;
    if (docType === "ZP" && newState === "PAID") {
        return confirm("Fakturuj.si môže podľa nastavenia firmy automaticky vystaviť DDP; táto automatika je dostupná iba platiteľom DPH. Odošle sa aj zadaný dátum úhrady. Pokračovať?");
    }
    if (["PP", "VF"].includes(docType) && newState === "PAID") {
        return true;
    }
    if (["PAID", "PARTIALLY_PAID"].includes(newState)) {
        return confirm("Týmto sa nastaví iba stav dokladu vo Fakturuj.si; nevytvorí sa záznam platby so sumou a dátumom. Pokračovať?");
    }
    if (["PAID", "PARTIALLY_PAID"].includes(previousState)
      && !["PAID", "PARTIALLY_PAID"].includes(newState)) {
        if (docType === "ZP") {
            return confirm("Fakturuj.si môže pri zmene stavu zálohovej faktúry odpojiť spárované bankové pohyby (vrátiť ich do stavu nespárované). Lokálne evidované platby a DDP sa týmto nezmenia. Pokračovať?");
        }
        if (["PP", "VF"].includes(docType)) {
            return confirm("Fakturuj.si pri prechode z uhradeného stavu vymaže všetky evidované platby faktúry a odpojí spárované bankové pohyby. Tieto platby sa automaticky neobnovia. Pokračovať?");
        }
        return confirm("Fakturuj.si pri zmene z uhradeného stavu môže odstrániť zaznamenané platby alebo odpojiť bankové pohyby. Tento krok nemusí byť možné vrátiť späť. Pokračovať?");
    }
    return true;
}

function updateInvoiceStatus(newState, select) {
    const previousState = select.dataset.currentState || select.value;
    if (docType === "ZP" && ["PAID", "PARTIALLY_PAID"].includes(newState)) {
        select.value = previousState;
        window.openAdvancePaymentDialog(
            currentSavedId,
            window.currentZpRemainingAmount,
            null,
            () => window.location.reload(),
        );
        return;
    }

    const saveButton = document.getElementById("saveInvoiceStatusBtn");
    const hasPendingChange = newState !== previousState;
    if (saveButton) {
        saveButton.style.display = hasPendingChange ? "inline-block" : "none";
        saveButton.disabled = !hasPendingChange;
        saveButton.classList.toggle("next-step-attention", hasPendingChange);
        saveButton.textContent = "Uložiť stav";
    }
}

async function saveInvoiceStatus() {
    const select = document.getElementById("invoiceStatusSelect");
    const saveButton = document.getElementById("saveInvoiceStatusBtn");
    if (!select || !saveButton) return;

    const previousState = select.dataset.currentState || select.value;
    const newState = select.value;
    if (newState === previousState) {
        saveButton.style.display = "none";
        return;
    }
    if (newState === "SENT") {
        saveButton.disabled = true;
        saveButton.textContent = "Ukladám...";
        if (await markDocumentSentToCustomerLocally()) {
            window.location.reload();
            return;
        }
        select.value = previousState;
        updateInvoiceStatus(previousState, select);
        return;
    }
    if (["PP", "VF"].includes(docType) && newState === "CANCELED" && previousState !== "CREATED") {
        alert("Faktúru možno stornovať iba zo stavu Vytvorená. Odoslanú alebo uhradenú faktúru opravte samostatným opravným dokladom.");
        select.value = previousState;
        updateInvoiceStatus(previousState, select);
        return;
    }
    if (docType === "ZP" && previousState === "SENT" && newState === "CREATED"
      && !confirm("Vrátiť zálohovú faktúru do stavu „Vytvorená“? Zmeny bude možné synchronizovať iba ak vo Fakturuj.si nie je evidovaná žiadna platba.")) {
        select.value = previousState;
        updateInvoiceStatus(previousState, select);
        return;
    }
    if (!confirmInvoiceStateChange(docType, Boolean(window.currentDocumentRemoteId), previousState, newState)) {
        select.value = previousState;
        updateInvoiceStatus(previousState, select);
        return;
    }

    if (docType === "ZP" && ["PAID", "PARTIALLY_PAID"].includes(newState)) {
        saveButton.disabled = true;
        saveButton.textContent = "Zadajte prijatú platbu...";
        window.openAdvancePaymentDialog(
            currentSavedId,
            window.currentZpRemainingAmount,
            null,
            () => window.location.reload(),
        );
        return;
    }

    if (newState === "PAID" && window.currentDocumentRemoteId
      && ["PP", "VF"].includes(docType)) {
        saveButton.disabled = true;
        saveButton.textContent = "Vyplňte údaje úhrady...";
        openRemoteInvoicePaymentDialog(previousState);
        return;
    }

    saveButton.disabled = true;
    saveButton.textContent = "Ukladám...";
    if (await updateRemoteStatus(newState)) {
        select.dataset.currentState = newState;
        window.location.reload();
        return;
    }

    select.value = previousState;
    updateInvoiceStatus(previousState, select);
}