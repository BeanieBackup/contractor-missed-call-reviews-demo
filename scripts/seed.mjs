import fs from "node:fs";
import path from "node:path";
import { loadSettings, ROOT } from "../src/settings.mjs";
import { createStorage } from "../src/storage.mjs";
import { seedDemo } from "../src/seed-data.mjs";

try {
  if (fs.existsSync(path.join(ROOT, ".env"))) process.loadEnvFile(path.join(ROOT, ".env"));
  const settings = loadSettings();
  if (settings.live) throw new Error("Seeding is disabled in live mode.");
  const storage = await createStorage(settings);
  try {
    if (process.argv.includes("--reset")) storage.clear();
    const count = seedDemo(storage, settings);
    console.log(count ? "Added " + count + " fictional calls and jobs to " + settings.dataFile :
      "Database already contains data. Use npm run seed -- --reset to replace demo data.");
  } finally { storage.close(); }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
