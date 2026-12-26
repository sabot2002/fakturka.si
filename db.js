const mysql = require("mysql2/promise");

let pool;

function getPool() {
  if (pool) return pool;

  const required = ["MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE"];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Chýbajú databázové nastavenia: ${missing.join(", ")}.`);
  }

  const port = Number(process.env.MYSQL_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("MYSQL_PORT musí byť platné číslo portu.");
  }

  pool = mysql.createPool({
    host: process.env.MYSQL_HOST,
    port,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || "",
    database: process.env.MYSQL_DATABASE,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: true,
  });

  return pool;
}

module.exports = { getPool };
