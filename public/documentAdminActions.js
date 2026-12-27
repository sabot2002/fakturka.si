(function exposeDocumentAdminActions(root, factory) {
  const actions = factory();
  if (typeof module === "object" && module.exports) module.exports = actions;
  if (root) root.documentAdminActions = actions;
}(typeof globalThis === "undefined" ? null : globalThis, () => {
  function isEffectivelyLocked({ isLocked, isPaid, isAdmin }) {
    return Boolean(isLocked || (isPaid && !isAdmin));
  }

  function canAdminUnlockDocument(docType) {
    return String(docType || "").toUpperCase() !== "DDP";
  }

  function canDeleteDocument({ isAdmin, isLocked, isPaid, docType, hasLinkedDocuments }) {
    if (String(docType || "").toUpperCase() === "CP" && hasLinkedDocuments) return false;
    return !isLocked && (isAdmin || !isPaid);
  }

  return { canAdminUnlockDocument, canDeleteDocument, isEffectivelyLocked };
}));
