import fs from "node:fs";
import path from "node:path";
import { createApp } from "./app.mjs";
import { loadSettings, ROOT } from "./settings.mjs";

async function main() {
  const file = path.join(ROOT, ".env");
  if (fs.existsSync(file)) process.loadEnvFile(file);
  const settings = loadSettings();
  const app = await createApp(settings);
  app.server.on("error", (e) => {
    console.error("Could not start server: " + e.message);
    process.exit(1);
  });
  app.server.listen(settings.port, settings.host, () => {
    const port = app.server.address().port;
    console.log(settings.brand.company.name + " missed calls and reviews — " + settings.mode + " mode");
    console.log("Dashboard: http://localhost:" + port + "/dashboard");
    if (!settings.live) {
      console.log("Simulator: http://localhost:" + port + "/simulator");
      console.log("Demo mode records messages only; no real SMS or email is sent.");
    }
  });
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      const timer = setTimeout(() => process.exit(1), 15000);
      timer.unref();
      await app.close();
      process.exit(0);
    });
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
