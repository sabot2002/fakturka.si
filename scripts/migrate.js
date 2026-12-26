require("dotenv").config();

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { getPool } = require("../db");

async function migrate() {
  const pool = getPool();
  let connection;

  try {
    connection = await pool.getConnection();
    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(191) NOT NULL PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const migrationsDir = path.join(__dirname, "..", "migrations");
    const files = fs.readdirSync(migrationsDir)
      .filter((file) => /^\d+_.+\.sql$/.test(file))
      .sort();

    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      const [rows] = await connection.execute(
        "SELECT checksum FROM schema_migrations WHERE version = ?",
        [file],
      );

      if (rows.length > 0) {
        if (rows[0].checksum !== checksum) {
          throw new Error(`Už aplikovaná migrácia ${file} bola zmenená.`);
        }
        continue;
      }

      const statements = sql.split(";").map((statement) => statement.trim()).filter(Boolean);
      for (const statement of statements) {
        await connection.query(statement);
      }

      await connection.execute(
        "INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)",
        [file, checksum],
      );
      console.log(`Migrácia aplikovaná: ${file}`);
    }

    console.log("Databázové migrácie sú aktuálne.");
  } finally {
    if (connection) connection.release();
    await pool.end();
  }
}

migrate().catch((error) => {
  console.error(`Databázová migrácia zlyhala: ${error.message}`);
  process.exitCode = 1;
});
