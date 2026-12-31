const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("shows each company's local identifier after its name", () => {
  const companiesHtml = fs.readFileSync(
    path.join(__dirname, "..", "public", "companies.html"),
    "utf8",
  );
  const headers = [...companiesHtml.matchAll(/<th>(.*?)<\/th>/g)]
    .map((match) => match[1]);

  assert.deepEqual(headers.slice(0, 3), [
    "Názov",
    "Lokálny identifikátor",
    "IČO",
  ]);
  assert.match(companiesHtml, /const identifierCell = tbody\.lastElementChild\.insertCell\(1\)/);
  assert.match(companiesHtml, /identifierCell\.textContent = .*String\(c\.id\)/);
});
