const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const projectDirectory = fs.realpathSync(path.join(__dirname, ".."));
const cacheDirectory = path.join(projectDirectory, ".cache", "puppeteer");
const puppeteerCli = path.join(
  projectDirectory,
  "node_modules",
  "puppeteer",
  "lib",
  "puppeteer",
  "node",
  "cli.js",
);
const environment = {
  ...process.env,
  PUPPETEER_CACHE_DIR: cacheDirectory,
};

async function ensureChrome() {
  const puppeteer = require("puppeteer");
  let executablePath = await puppeteer.executablePath();

  const verifyChrome = () => {
    const result = spawnSync(executablePath, ["--version"], {
      cwd: projectDirectory,
      env: environment,
      encoding: "utf8",
      timeout: 15000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const details = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
      throw new Error(`Chrome sa nepodarilo spustiť.${details ? `\n${details}` : ""}`);
    }
    console.info(`Puppeteer Chrome je dostupný: ${executablePath}`);
  };

  try {
    fs.accessSync(executablePath, fs.constants.X_OK);
    verifyChrome();
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
    console.info("Chrome chýba v release cache; inštalujem Puppeteer Chrome.");
    const result = spawnSync(
      process.execPath,
      [puppeteerCli, "browsers", "install", "chrome"],
      {
        cwd: projectDirectory,
        env: environment,
        stdio: "inherit",
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`Inštalácia Chrome zlyhala s kódom ${result.status}.`);
    }

    executablePath = await puppeteer.executablePath();
    fs.accessSync(executablePath, fs.constants.X_OK);
    verifyChrome();
  }
}

async function startServer() {
  process.env.PUPPETEER_CACHE_DIR = cacheDirectory;
  await ensureChrome();

  const server = spawn(process.execPath, ["server.js"], {
    cwd: projectDirectory,
    env: environment,
    stdio: "inherit",
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.kill(signal));
  }
  server.on("error", (error) => {
    console.error("Nepodarilo sa spustiť server:", error);
    process.exitCode = 1;
  });
  server.on("exit", (code, signal) => {
    process.exitCode = signal ? 1 : code ?? 1;
  });
}

startServer().catch((error) => {
  console.error("Nepodarilo sa pripraviť Chrome pre generovanie PDF:", error);
  process.exitCode = 1;
});
