const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectDirectory = path.join(__dirname, "..");
const puppeteerCli = path.join(
  projectDirectory,
  "node_modules",
  "puppeteer",
  "lib",
  "puppeteer",
  "node",
  "cli.js",
);
const cacheDirectory = path.join(projectDirectory, ".cache", "puppeteer");
const result = spawnSync(
  process.execPath,
  [puppeteerCli, "browsers", "install", "chrome"],
  {
    cwd: projectDirectory,
    env: { ...process.env, PUPPETEER_CACHE_DIR: cacheDirectory },
    stdio: "inherit",
  },
);

if (result.error) throw result.error;
if (result.status !== 0) {
  process.exitCode = result.status || 1;
}
