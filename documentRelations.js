const fs = require("node:fs");
const path = require("node:path");
const { XMLParser } = require("fast-xml-parser");

function hasLinkedChildDocument(documentsDirectory, parentDocument) {
  if (!fs.existsSync(documentsDirectory)) return false;

  const directories = [
    documentsDirectory,
    ...fs.readdirSync(documentsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name))
      .map((entry) => path.join(documentsDirectory, entry.name)),
  ];
  const parser = new XMLParser();

  for (const directory of directories) {
    for (const file of fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === ".xml")) {
      const document = parser.parse(fs.readFileSync(path.join(directory, file.name), "utf8")).document;
      if (String(document?.parentDocument || "") === String(parentDocument)) return true;
    }
  }

  return false;
}

module.exports = { hasLinkedChildDocument };
