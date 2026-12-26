const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function createCompanyItemStore({ directory, legacyPath }) {
  fs.mkdirSync(directory, { recursive: true });

  function getPath(companyId) {
    const id = companyId == null ? "" : String(companyId).trim();
    if (!id) throw new Error("Vyberte firmu pre prácu s cenníkom.");

    const fileName = `${crypto.createHash("sha256").update(id).digest("hex")}.json`;
    const filePath = path.join(directory, fileName);
    if (!fs.existsSync(filePath)) {
      const initialItems = fs.existsSync(legacyPath)
        ? JSON.parse(fs.readFileSync(legacyPath, "utf8"))
        : [];
      fs.writeFileSync(filePath, JSON.stringify(initialItems, null, 2));
    }
    return filePath;
  }

  return {
    read(companyId) {
      return JSON.parse(fs.readFileSync(getPath(companyId), "utf8"));
    },
    write(companyId, items) {
      fs.writeFileSync(getPath(companyId), JSON.stringify(items, null, 2));
    },
  };
}

module.exports = { createCompanyItemStore };
