import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { buildStatic } from "../scripts/build-static.mjs";
import { DEMO_PASSWORD } from "../src/settings.mjs";

const prefix = "/contractor-missed-call-reviews-demo/";
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

test("static demo builds under a subpath and runs entirely in browser storage", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reviews-static-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const out = await buildStatic({ outDir: path.join(tmp, "dist"), basePath: prefix });
  const files = walk(out);
  const pages = files.filter(f => f.endsWith(".html"));
  assert.ok(pages.length >= 6);

  for (const file of pages) {
    const html = fs.readFileSync(file, "utf8");
    assert.equal((html.match(/<meta name="robots" content="noindex,nofollow">/g) || []).length, 1, file);
    assert.ok(html.includes("Demo — fictional business, no real calls or texts"), file);
    assert.ok(html.includes('id="sd-reset"'), file);
    assert.ok(html.includes("connect-src 'none'"), file);
    assert.ok(!html.includes('type="password"'), file);
    for (const [, ref] of html.matchAll(/(?:href|src|action)="([^"]+)"/g)) {
      if (ref.startsWith("#")) continue;
      const u = new URL(ref.replaceAll("&amp;", "&"), "https://example.com" + prefix);
      assert.equal(u.origin, "https://example.com", file + ": " + ref);
      assert.ok(u.pathname.startsWith(prefix), file + ": " + ref);
      let target = path.join(out, decodeURIComponent(u.pathname.slice(prefix.length)));
      if (u.pathname.endsWith("/")) target = path.join(target, "index.html");
      assert.ok(fs.existsSync(target), file + " references missing " + ref);
    }
  }
  for (const file of files.filter(f => f.endsWith(".css"))) {
    for (const [, ref] of fs.readFileSync(file, "utf8").matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(file), ref)), file + ": " + ref);
    }
  }
  for (const file of files.filter(f => /\.(html|js|css)$/.test(f))) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!text.includes(DEMO_PASSWORD), "Password found in " + file);
    assert.ok(!/(?:import|export)\s/.test(text) && !/require\s*\(/.test(text), "Module dependency found in " + file);
    if (file.endsWith(".js")) new vm.Script(text, { filename: file });
  }
  assert.equal(fs.readFileSync(path.join(out, "robots.txt"), "utf8"), "User-agent: *\nDisallow: /\n");

  const saved = new Map();
  const code = fs.readFileSync(path.join(out, "assets/demo.js"), "utf8");
  function loadBrowser() {
    const handlers = new Map();
    const element = () => ({
      hidden: false, innerHTML: "", textContent: "", offsetHeight: 80,
      addEventListener(type, fn) { this[type] = fn; },
    });
    const elements = new Map();
    const document = {
      body: { dataset: { root: prefix, page: "booking" } },
      documentElement: { style: { setProperty() {} } },
      querySelector(s) {
        if (s === "#sd-storage-warning") return null;
        if (!elements.has(s)) elements.set(s, element());
        return elements.get(s);
      },
      addEventListener() {},
    };
    const location = new URL("https://example.com" + prefix + "booking/");
    const context = {
      console, crypto: webcrypto, URL, URLSearchParams, Response, Request,
      structuredClone, btoa, atob, Intl, Date, Uint8Array,
      document, location,
      localStorage: {
        getItem: k => saved.has(k) ? saved.get(k) : null,
        setItem: (k, v) => saved.set(k, String(v)),
        removeItem: k => saved.delete(k),
      },
      window: {
        addEventListener(type, fn) {
          if (!handlers.has(type)) handlers.set(type, []);
          handlers.get(type).push(fn);
        },
      },
    };
    vm.createContext(context);
    vm.runInContext(code, context);
    return {
      elements,
      async api(route, body) {
        const r = await context.window.fetch(route, body === undefined ? {} : {
          method: "POST", body: JSON.stringify(body),
        });
        const data = await r.json();
        assert.ok(r.ok, route + ": " + JSON.stringify(data));
        return data;
      },
      fetch: context.window.fetch,
    };
  }

  const browser = loadBrowser();
  const initial = await browser.api("/api/state?period=all");
  assert.ok(initial.calls.length > 0);
  const phone = "555-555-0180";
  const { call } = await browser.api("/api/simulate", { action: "call", phone, outcome: "no-answer" });
  assert.equal(call.status, "missed");
  let state = await browser.api("/api/state?period=all");
  assert.ok(state.messages.some(m => m.threadId === call.threadId && m.kind === "textback" && m.status === "simulated"));
  await browser.api("/api/simulate", { action: "sms", phone, body: "Can you fix my AC?" });
  await browser.api("/api/threads/" + call.threadId + "/reply", { body: "Yes, today at 3 PM." });
  const created = await browser.api("/api/jobs", { name: "Jordan Demo", phone, service: "AC repair", status: "open", sms_consent: true });
  await browser.api("/api/jobs/" + created.id + "/complete", {});

  const reloaded = loadBrowser();
  state = await reloaded.api("/api/state?period=all");
  assert.equal(state.stats.recovered, initial.stats.recovered + 1);
  assert.equal(state.stats.estimatedRevenue, initial.stats.estimatedRevenue + 450);
  assert.ok(state.messages.some(m => m.body === "Yes, today at 3 PM."));
  const job = state.jobs.find(j => j.id === created.id);
  assert.equal(job.status, "completed");
  assert.ok(job.reviewUrl.startsWith("https://example.com" + prefix + "review/?token="));
  assert.ok(state.messages.some(m => m.jobId === job.id && m.kind === "review" && m.status === "simulated"));
  await assert.rejects(reloaded.fetch("https://api.twilio.com/test"), /Network requests are disabled/);

  reloaded.elements.get("#sd-reset").click();
  await new Promise(resolve => setImmediate(resolve));
  const reset = await loadBrowser().api("/api/state?period=all");
  assert.equal(reset.calls.length, initial.calls.length);
  assert.equal(reset.jobs.length, initial.jobs.length);
});

test("static build uses relative links by default and refuses unsafe output paths", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reviews-static-relative-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // Use an empty inherited value? Explicit override keeps this test independent of CI.
  const outDir = path.join(tmp, "site");
  const previous = process.env.BASE_PATH;
  delete process.env.BASE_PATH;
  let pending;
  try { pending = buildStatic({ outDir }); }
  finally {
    if (previous !== undefined) process.env.BASE_PATH = previous;
  }
  await pending;
  const html = fs.readFileSync(path.join(outDir, "dashboard/index.html"), "utf8");
  assert.ok(html.includes('href="../assets/styles.css"'));
  await assert.rejects(buildStatic({ outDir: path.resolve(".") }), /Refusing to build/);
});
