const assert = require("node:assert/strict");
const test = require("node:test");
const {
  canAccessClient,
  canAccessCompany,
  filterCompaniesForUser,
  getUserCompanyIds,
  normalizeCompanyIds,
} = require("../companyAccess");

const settings = {
  users: {
    USER_1: { allowedCompanyIds: ["company-a", "company-a", " company-b "] },
    USER_2: { allowedCompanyIds: ["company-b"] },
  },
};

test("normalizes assigned company IDs and denies unassigned companies", () => {
  const user = { key: "USER_1" };
  assert.deepEqual(getUserCompanyIds(user, settings), ["company-a", "company-b"]);
  assert.equal(canAccessCompany(user, settings, "company-a"), true);
  assert.equal(canAccessCompany(user, settings, "company-c"), false);
  assert.equal(canAccessCompany({ key: "USER_3" }, settings, "company-a"), false);
});

test("administrators can access all companies and clients", () => {
  const user = { key: "USER_1" };
  assert.equal(canAccessCompany(user, settings, "company-c", true), true);
  assert.equal(canAccessClient({ allowedCompanies: ["company-c"] }, ["company-a"], true), true);
});

test("filters company and client lists to explicit assignments", () => {
  const user = { key: "USER_1" };
  const companies = [
    { id: "company-a" },
    { id: "company-b" },
    { id: "company-c" },
  ];
  assert.deepEqual(
    filterCompaniesForUser(companies, user, settings).map((company) => company.id),
    ["company-a", "company-b"],
  );
  assert.equal(canAccessClient({ allowedCompanies: ["company-b"] }, getUserCompanyIds(user, settings)), true);
  assert.equal(canAccessClient({ allowedCompanies: [] }, getUserCompanyIds(user, settings)), true);
  assert.equal(canAccessClient({ allowedCompanies: [] }, [], false), false);
  assert.deepEqual(normalizeCompanyIds(null), []);
});
