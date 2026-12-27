const assert = require("node:assert/strict");
const test = require("node:test");
const {
  canAdminUnlockDocument,
  canDeleteDocument,
  isEffectivelyLocked,
} = require("../public/documentAdminActions");

test("administrators can unlock PP and ZP, including paid advances with a settlement invoice", () => {
  assert.equal(canAdminUnlockDocument("PP"), true);
  assert.equal(canAdminUnlockDocument("ZP"), true);
  assert.equal(canAdminUnlockDocument("DDP"), false);
});

test("paid documents remain locked for users but administrators can clear their lock", () => {
  assert.equal(isEffectivelyLocked({ isLocked: false, isPaid: true, isAdmin: false }), true);
  assert.equal(isEffectivelyLocked({ isLocked: false, isPaid: true, isAdmin: true }), false);
  assert.equal(isEffectivelyLocked({ isLocked: true, isPaid: true, isAdmin: true }), true);
});

test("administrators can delete paid documents only after unlocking them", () => {
  assert.equal(canDeleteDocument({
    isAdmin: true, isLocked: false, isPaid: true, docType: "PP",
  }), true);
  assert.equal(canDeleteDocument({
    isAdmin: true, isLocked: true, isPaid: true, docType: "ZP",
  }), false);
  assert.equal(canDeleteDocument({
    isAdmin: false, isLocked: false, isPaid: true, docType: "PP",
  }), false);
});

test("a quotation linked to another document cannot be deleted, even by an administrator", () => {
  assert.equal(canDeleteDocument({
    isAdmin: true,
    isLocked: false,
    isPaid: false,
    docType: "CP",
    hasLinkedDocuments: true,
  }), false);
});
