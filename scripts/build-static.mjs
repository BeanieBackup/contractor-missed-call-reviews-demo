// Builds a browser-only copy of the demo. The Node server and its source stay unchanged.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.mjs";
import { createStorage } from "../src/storage.mjs";
import { loadSettings, escapeHtml as esc } from "../src/settings.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const main = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function replace(text, from, to) {
  if (!text.includes(from)) throw new Error("Static build could not find expected text: " + from);
  return text.split(from).join(to);
}

function bundle(extra) {
  const modules = new Map();
  function load(id) {
    if (modules.has(id)) return;
    let code = read(id);
    modules.set(id, "");
    if (id === "src/settings.mjs") {
      // Only validation helpers are needed; never ship authentication settings.
      const start = code.indexOf("export class HttpError");
      const end = code.indexOf("export function loadSettings");
      if (start < 0 || end < start) throw new Error("Could not extract validation helpers.");
      code = code.slice(start, end);
    }
    if (id === "src/service.mjs") {
      code = replace(code, 'settings.publicUrl + "/r/" + job.token', 'settings.publicUrl + "/review/?token=" + job.token');
      code = replace(code, 'settings.publicUrl + "/unsubscribe/" + job.token', 'settings.publicUrl + "/unsubscribe/?token=" + job.token');
      code = replace(code, 'settings.publicUrl + "/dashboard"', 'settings.publicUrl + "/dashboard/"');
    }
    if (id === "src/seed-data.mjs") {
      code = replace(code, 'settings.publicUrl + "/r/" + token', 'settings.publicUrl + "/review/?token=" + token');
      code = replace(code, 'settings.publicUrl + "/unsubscribe/" + token', 'settings.publicUrl + "/unsubscribe/?token=" + token');
    }
    const exported = [];
    code = code.replace(/^import\s+(.+?)\s+from\s+["']([^"']+)["'];?\s*$/gm, (_, spec, dep) => {
      let target;
      if (dep === "node:crypto") target = "node:crypto";
      else if (dep.startsWith(".")) target = path.posix.normalize(path.posix.join(path.posix.dirname(id), dep));
      else throw new Error("Unsupported browser dependency " + dep + " in " + id);
      if (target !== "node:crypto") load(target);
      const req = "__require(" + JSON.stringify(target) + ")";
      if (spec.startsWith("{")) {
        const names = spec.slice(1, -1).split(",").map(s => s.trim()).filter(Boolean)
          .map(s => s.replace(/\s+as\s+/, ": ")).join(", ");
        return "const { " + names + " } = " + req + ";";
      }
      return "const " + spec.trim() + " = " + req + ".default;";
    });
    code = code.replace(/^export default /m, () => "exports.default = ");
    code = code.replace(/^export (async function|function|class|const|let) ([A-Za-z_$][\w$]*)/gm, (_, kind, name) => {
      exported.push(name);
      return kind + " " + name;
    });
    if (/^\s*(import|export)\s/m.test(code)) throw new Error("Unsupported module syntax in " + id);
    code += "\n" + exported.map(n => "Object.defineProperty(exports, " + JSON.stringify(n) + ", { enumerable: true, get: () => " + n + " });").join("\n");
    modules.set(id, code);
  }
  for (const id of ["business.config.mjs", "src/settings.mjs", "src/service.mjs", "src/seed-data.mjs"]) load(id);
  const defs = [...modules].map(([id, code]) => JSON.stringify(id) + ": function(exports, __require) {\n" + code + "\n}");
  return "(() => {\n\"use strict\";\nconst __defs = {\n" + defs.join(",\n") + "\n};\n" + extra + "\n})();\n";
}

async function captureTemplates() {
  const password = crypto.randomUUID();
  const settings = loadSettings({ STORAGE: "json", DASHBOARD_PASSWORD: password, PUBLIC_BASE_URL: "http://localhost:3001" });
  settings.dataFile = ":memory:";
  const silent = { log() {}, error() {} };
  const provider = { name: "console", async send() { return { id: "build" }; } };
  const storage = await createStorage(settings);
  const app = await createApp(settings, {
    storage, logger: silent, autoStart: false,
    providers: { sms: provider, email: provider },
    fetchImpl: async () => { throw new Error("Network disabled during static build."); },
  });
  try {
    await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + app.server.address().port;
    const get = async (route) => {
      const r = await fetch(origin + route);
      if (!r.ok) throw new Error("Could not render " + route + ": " + r.status);
      return r.text();
    };
    const job = () => app.service.createJob({
      name: "ZZDEMOCUSTOMER", phone: "555-555-0199", email: "build@example.com",
      service: "ZZDEMOSERVICE", channel: "sms", sms_consent: true,
    }, "dashboard", true).job;

    const pages = {};
    function capture(key, html, token = "") {
      let out = html.split("ZZDEMOCUSTOMER").join("@@FIRSTNAME@@").split("ZZDEMOSERVICE").join("@@SERVICE@@");
      if (token) {
        out = out.split("/r/" + token + "/rate").join("@@RATE@@")
          .split("/r/" + token + "/feedback").join("@@FEEDBACK@@")
          .split("/r/" + token + "/google").join("@@GOOGLE@@");
      }
      pages[key] = out;
    }
    const unrated = job();
    capture("rate", await get("/r/" + unrated.token), unrated.token);
    capture("unsubscribe", await get("/unsubscribe/" + unrated.token), unrated.token);
    const high = job();
    app.service.rate(high.token, 5);
    capture("high", await get("/r/" + high.token), high.token);
    const low = job();
    app.service.rate(low.token, 2);
    capture("low", await get("/r/" + low.token), low.token);
    app.service.feedback(low.token, "Build sample");
    capture("received", await get("/r/" + low.token), low.token);
    capture("google", await get("/demo/google-review"));
    const theme = await get("/theme.css");
    const csv = await (await fetch(origin + "/api/sample.csv", {
      headers: { Authorization: "Basic " + Buffer.from(settings.username + ":" + password).toString("base64") },
    })).text();
    return { pages, theme, csv };
  } finally {
    await app.close();
  }
}

export async function buildStatic({ outDir = path.join(ROOT, "dist"), basePath = process.env.BASE_PATH } = {}) {
  outDir = path.resolve(outDir);
  if (outDir === ROOT || ROOT.startsWith(outDir + path.sep) ||
      (outDir.startsWith(ROOT + path.sep) && outDir !== path.join(ROOT, "dist"))) {
    throw new Error("Refusing to build into " + outDir);
  }
  let fixed = null;
  if (basePath !== undefined) {
    if (!/^[A-Za-z0-9_./-]*$/.test(basePath) || basePath.split("/").includes("..")) throw new Error("Invalid BASE_PATH.");
    const trimmed = basePath.replace(/^\/+|\/+$/g, "");
    fixed = trimmed ? "/" + trimmed + "/" : "/";
  }
  const { pages, theme, csv } = await captureTemplates();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
  const write = (p, content) => {
    const dest = path.join(outDir, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  };

  const settings = loadSettings({ STORAGE: "json" });
  const brand = structuredClone(settings.brand);
  const company = esc(brand.company.name);
  const csp = "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

  function rootFor(file) {
    if (fixed !== null) return fixed;
    if (file === "404.html") return "/contractor-missed-call-reviews-demo/";
    const depth = file.split("/").length - 1;
    return depth ? "../".repeat(depth) : "./";
  }

  function decorate(file, html, page, scripts = []) {
    const root = rootFor(file);
    const link = p => root + p;
    let out = html;
    // Rewrite original server asset paths before inserting the demo's own links.
    out = html.replace(/(href|src|action)="(\/[^"]*)"/g, (_, attr, value) => {
      if (value === "/theme.css") return attr + '="' + link("theme.css") + '"';
      if (value.startsWith("/assets/")) return attr + '="' + link(value.slice(1)) + '"';
      throw new Error("Unmapped absolute URL in " + file + ": " + value);
    }).split("__ROOT__").join(root);
    out = out.replace(/<meta name="robots"[^>]*>/g, "");
    out = out.replace(/<script src="[^"]*dashboard\.js" defer><\/script>/g, "");
    const head = '<meta name="robots" content="noindex,nofollow">' +
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
      '<link rel="stylesheet" href="' + link("assets/static.css") + '">';
    out = out.replace(/(<meta charset="utf-8">)/i, () => '<meta charset="utf-8">' + head);
    out = out.replace(/<title>([\s\S]*?)<\/title>/, (_, title) => "<title>Demo — " + title + "</title>");
    const nav = [
      ["landing", "", "Tour"], ["simulator", "simulator/", "Phone simulator"],
      ["dashboard", "dashboard/", "Dashboard"], ["conversations", "dashboard/#conversations", "Conversations"],
    ];
    const bar = '<div class="sd-header" id="sd-header"><div class="sd-banner" role="note"><strong>Demo — fictional business, no real calls or texts</strong></div>' +
      '<nav class="sd-nav" aria-label="Demo navigation">' +
      '<a class="sd-brand" href="' + link("") + '" aria-label="' + company + ' demo tour"><img src="' + link("assets/icon.svg") + '" alt="" width="30" height="30"><span>' + esc(brand.company.shortName) + '<small>' + esc(brand.company.wordmark) + '</small></span></a>' +
      nav.map(([key, p, label]) => '<a href="' + link(p) + '"' + (key === page ? ' aria-current="page"' : "") + ">" + label + "</a>").join("") +
      '<button type="button" id="sd-reset">Reset demo</button></nav></div>';
    out = out.replace(/<body([^>]*)>/, (_, attrs) => '<body' + attrs + ' data-page="' + page + '" data-root="' + root + '">' + bar);
    const tags = ["demo.js", ...scripts].map(s => '<script src="' + link("assets/" + s) + '" defer><\/script>').join("");
    out = out.replace("</body>", () => tags + "</body>");
    write(file, out);
  }

  function custom(title, content, cls = "") {
    return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + " — " + company + "</title>" +
      '<link rel="icon" href="/assets/icon.svg" type="image/svg+xml"><link rel="icon" href="/assets/brand/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png"><link rel="stylesheet" href="/theme.css">' +
      '<link rel="stylesheet" href="/assets/styles.css"><link rel="stylesheet" href="/assets/app.css"></head>' +
      '<body class="' + cls + '">' + content + "</body></html>";
  }
  const templates = Object.fromEntries(Object.entries(pages).map(([k, html]) => {
    const m = html.match(/<main class="review-card">([\s\S]*?)<\/main>/);
    if (!m) throw new Error("Review template has no main content: " + k);
    return [k, m[1]];
  }));

  const landing = custom("Missed-call text-back & reviews",
    '<main class="sd-wrap">' +
    '<section class="sd-hero"><div><p class="sd-kicker">' + company + " · " + esc(brand.company.trades) + "</p>" +
    "<h1>Every missed call gets a text back. Every finished job gets a follow-up.</h1>" +
    "<p>Play both sides of the conversation. Miss a customer's call, reply as the customer and as the owner, then finish the job and see what happens when the customer leaves a rating.</p>" +
    '<div class="sd-buttons"><a class="btn primary" href="__ROOT__simulator/">Start the guided demo →</a><a class="btn outline" href="__ROOT__dashboard/">View owner dashboard</a></div>' +
    '<p class="sd-fine">Everything runs in your browser with fictional data. Your changes stay on this device until you reset the demo.</p></div>' +
    '<div class="sd-hero-card"><p class="sd-kicker">Example conversation</p><div class="sd-call-note">Missed call · 2:14 PM</div>' +
    '<div class="sd-msg">' + company + ": Sorry we missed you, what can we help with?</div>" +
    '<div class="sd-msg customer">My AC stopped working. Can someone come today?</div>' +
    '<div class="sd-msg">' + esc(brand.owner.name) + ": Yes, we can be there at 3 PM.</div>" +
    '<div class="sd-recovered">✓ Missed call recovered</div></div></section>' +
    '<section class="stats sd-stats" aria-label="Demo statistics">' +
    '<div class="stat"><p>Missed calls recovered</p><div class="stat-value" id="landing-recovered">—</div><small>Across all demo activity</small></div>' +
    '<div class="stat featured"><p>Estimated revenue saved</p><div class="stat-value" id="landing-revenue">—</div><small>Illustrative estimate, not actual sales</small></div>' +
    '<div class="stat"><p>Review requests sent</p><div class="stat-value" id="landing-reviews">—</div><small>After completed jobs</small></div>' +
    '<div class="stat"><p>Average customer rating</p><div class="stat-value" id="landing-rating">—</div><small>From fictional customers</small></div></section>' +
    '<section><h2 class="sd-section-title">Take the two-minute tour</h2><div class="sd-steps">' +
    [
      ["1", "Miss a call", "See the automatic text appear on the customer's phone.", "simulator/", "Open phone simulator"],
      ["2", "Continue the conversation", "Text back as the customer, then answer as the business owner from the dashboard.", "dashboard/#conversations", "Open conversations"],
      ["3", "Complete the job", "Mark a job complete to send a simulated review request.", "dashboard/#reviews", "Open jobs & reviews"],
      ["4", "Try both customer ratings", "See how a happy customer is invited to leave a review and how a disappointed customer can send private feedback.", "review/", "Open rating page"],
    ].map(([n, title, text, href, label]) => '<article class="panel sd-step"><span class="sd-number">' + n + "</span><h3>" + title + "</h3><p>" + text + '</p><a class="text-link" href="__ROOT__' + href + '">' + label + " →</a></article>").join("") +
    '</div><div class="panel sd-rating-shortcuts"><div><h2>Jump straight to a rating</h2><p class="muted">4–5 stars opens a placeholder review page. 1–3 stars opens a private feedback form.</p></div>' +
    '<div class="sd-buttons"><a class="btn outline" href="__ROOT__review/?sample=happy">Explore the 4–5 star path</a><a class="btn outline" href="__ROOT__review/?sample=low">Explore the 1–3 star path</a></div></div></section>' +
    '<aside class="sd-privacy"><strong>The real owner dashboard is password-protected.</strong> This public copy opens without a login so you can explore. It contains only fictional customers and never sends texts or emails.</aside>' +
    "<footer>" + company + " · Interactive sales demo</footer></main>");

  const simulator = custom("Phone simulator",
    '<main class="sd-wrap"><div class="sd-page-head"><p class="eyebrow">Guided simulator</p><h1>See what happens after a missed call.</h1>' +
    '<p class="muted">Use fictional details only. Nothing on this page sends a real message.</p></div>' +
    '<div class="sd-sim"><section class="panel sd-control sd-start"><div class="sd-control-head"><span class="sd-number">1</span><h2>Miss a customer\'s call</h2></div>' +
    '<p>You\'re on a job and can\'t pick up. The customer automatically receives a text.</p>' +
    '<div class="sd-options"><label>Customer<select id="tour-customer" aria-label="Customer"></select></label>' +
    '<label>Simulate at<select id="tour-time" aria-label="Simulate at"><option value="open">During business hours</option><option value="after-hours">After hours</option><option value="quiet">Quiet hours</option><option value="auto">Actual current time</option></select></label></div>' +
    '<div class="sd-buttons"><button class="btn primary" id="miss-call" type="button">Miss a call</button><button class="btn outline" id="new-customer" type="button">New customer</button></div>' +
    '<p class="footnote" id="call-help"></p><div id="sim-status" class="sd-status" role="status" aria-live="polite"></div></section>' +
    '<div class="sd-phone-col"><div class="sd-phone"><div class="sd-phone-top"><span>Text messages</span><span>Simulated</span></div>' +
    '<div class="sd-phone-head"><img src="/assets/icon.svg" alt="" width="38" height="38"><div><strong>' + company + '</strong><small id="phone-customer"></small></div></div>' +
    '<div class="sd-phone-messages" id="phone-messages" aria-live="polite"></div>' +
    '<form class="sd-phone-form" id="customer-form"><label for="customer-message">Reply as the customer</label><textarea id="customer-message" name="body" rows="2" maxlength="1600" required placeholder="Type a customer message…"></textarea>' +
    '<button class="btn primary" type="submit" id="customer-send">Send customer reply</button></form></div></div>' +
    '<div class="sd-controls">' +
    '<section class="panel sd-control"><div class="sd-control-head"><span class="sd-number">2</span><h2>Continue the conversation</h2></div>' +
    '<p>Reply as the customer on the phone, then open the owner\'s dashboard to answer them.</p>' +
    '<div class="sd-buttons"><a class="btn outline" id="owner-conversation" href="__ROOT__dashboard/#conversations">Reply as owner in dashboard →</a></div></section>' +
    '<section class="panel sd-control"><div class="sd-control-head"><span class="sd-number">3</span><h2>Mark the job complete</h2></div>' +
    '<p id="job-description">The customer receives a request to rate your work.</p>' +
    '<div class="sd-buttons"><button class="btn primary" id="complete-job" type="button">Mark job complete</button></div>' +
    '<div id="review-request" class="sd-review-request" hidden></div></section>' +
    '<section class="panel sd-control"><div class="sd-control-head"><span class="sd-number">4</span><h2>Rate the job as the customer</h2></div>' +
    '<p id="rating-description">Choose 4 or 5 stars to see the review invitation, or 1 to 3 stars to leave private feedback.</p>' +
    '<div class="sd-buttons"><a class="btn primary" id="open-rating" href="__ROOT__review/">Open rating page →</a><a class="btn outline" href="__ROOT__dashboard/">View dashboard stats</a></div></section>' +
    '<section class="stats sd-stats sd-mini" aria-label="Demo statistics">' +
    '<div class="stat"><p>Missed calls recovered</p><div class="stat-value" id="sim-recovered">—</div></div>' +
    '<div class="stat featured"><p>Estimated revenue saved</p><div class="stat-value" id="sim-revenue">—</div><small>Illustrative estimate</small></div></section>' +
    '<p class="footnote sd-after"><a class="text-link" href="__ROOT__dashboard/#simulator">Open advanced simulator →</a><br>Test busy calls, answered calls, opt-outs, and reminders.</p>' +
    "</div></div></main>");

  decorate("index.html", landing, "landing");
  decorate("simulator/index.html", simulator, "simulator");

  let dash = read("src/public/dashboard.html").replace(/\{\{(\w+)\}\}/g, (_, key) => esc({
    company: brand.company.name, shortName: brand.company.shortName,
    wordmark: brand.company.wordmark, trades: brand.company.trades,
  }[key] || ""));
  dash = replace(dash, '<button class="logout" data-action="logout">Sign out</button>', "");
  dash = replace(dash, '<button class="btn outline small mobile-only" data-action="logout">Sign out</button>', "");
  dash = replace(dash, "<p>Missed-call text-back and review requests for " + company + ".</p>",
    "<p>The real owner dashboard is password-protected. This public demo needs no login.</p>");
  dash = replace(dash, '<div class="content">',
    '<div class="content"><p class="sd-dashboard-note">Public demo dashboard — no login needed. The real owner dashboard is password-protected.</p><div id="sd-next" class="sd-context" hidden></div>');
  dash = replace(dash, '<a class="nav-item" href="#simulator" data-nav="simulator"', '<a class="nav-item" href="__ROOT__simulator/" data-nav="simulator"');
  dash = replace(dash, "><span>▷</span>Demo simulator</a>", "><span>▷</span>Demo simulator</a>");
  decorate("dashboard/index.html", dash, "dashboard", ["dashboard.js"]);

  let js = read("src/public/dashboard.js");
  js = replace(js, 'let state = null, period = "month", selected = null,',
    'const initialThread = new URLSearchParams(location.search).get("thread");\n  let state = null, period = "all", selected = initialThread,');
  js = replace(js, "let mobileThread = false;", "let mobileThread = Boolean(initialThread);");
  js = replace(js, 'e("/r/" + encodeURIComponent(j.token))', 'e(window.StaticDemo.url("review/?token=" + encodeURIComponent(j.token)))');
  js = replace(js, 'href="/r/\' + e(j.token) + \'"', 'href="\' + e(window.StaticDemo.url("review/?token=" + encodeURIComponent(j.token))) + \'"');
  js = replace(js, 'href="/api/sample.csv"', 'download="completed-jobs-sample.csv" href="\' + e(window.StaticDemo.url("assets/sample.csv")) + \'"');
  js = replace(js, 'location.href = "/login";', 'location.href = window.StaticDemo.url("");');
  js = js.replaceAll(' target="_blank" rel="noopener"', "");
  js = replace(js, 'toast("Job completed. Check its review request status.");',
    'window.StaticDemo.completed(form.dataset.id);\n      toast("Job completed. Check its review request status.");');
  if (/["']\/(?:login|dashboard|assets|r\/)/.test(js)) throw new Error("Dashboard still contains an absolute server URL.");
  write("assets/dashboard.js", js);

  for (const [file, page, title, initial] of [
    ["review/index.html", "review", "How did we do?", '<p class="eyebrow">Your recent visit</p><h1>Customer rating</h1><p>Open the simulator to complete a job and receive a review request.</p>'],
    ["google-review/index.html", "google", "Placeholder review page", '<h1>This would open Google.</h1>'],
    ["unsubscribe/index.html", "unsubscribe", "Unsubscribe", '<h1>Review email unsubscribe</h1>'],
    ["booking/index.html", "booking", "Booking placeholder", '<p class="eyebrow">Demo only</p><h1>Booking page placeholder</h1><p class="review-lead">In a live setup, this link opens the contractor\'s own booking or quote page. This demo does not book appointments.</p><a class="btn primary full" href="__ROOT__simulator/">Back to phone simulator</a>'],
  ]) {
    let html = pages.rate.replace(/<main class="review-card">[\s\S]*?<\/main>/, () => '<main class="review-card" id="review-card">' + initial + "</main>");
    html = html.replace(/<title>[\s\S]*?<\/title>/, () => "<title>" + esc(title) + " — " + company + "</title>");
    decorate(file, html, page);
  }

  decorate("404.html", custom("Page not found", '<main class="review-card"><h1>Page not found</h1><p class="review-lead">This demo page does not exist.</p>' +
    '<a class="btn primary" href="__ROOT__">Back to the demo tour</a></main>', "review-body"), "404");

  const config = {
    brand, ownerPhone: settings.ownerPhone, smsPrefixes: settings.smsPrefixes,
    dailyLimit: settings.dailyLimit, templates,
  };
  const runtime = read("src/static-demo/runtime.js")
    .replace("__STATIC_CONFIG__", () => JSON.stringify(config).replace(/</g, "\\u003c"));
  write("assets/demo.js", bundle(runtime));
  write("theme.css", theme);
  write("assets/sample.csv", csv);
  const brandDir = path.join(ROOT, "src/public/brand");
  if (fs.existsSync(brandDir)) {
    for (const name of fs.readdirSync(brandDir)) {
      write("assets/brand/" + name, fs.readFileSync(path.join(brandDir, name)));
    }
  }
  for (const name of ["styles.css", "app.css", "icon.svg", "fonts/dm-sans.woff", "fonts/dm-serif.woff", "fonts/LICENSE.txt"]) {
    let data = fs.readFileSync(path.join(ROOT, "src/public", name));
    if (name.endsWith(".css")) data = data.toString("utf8").replaceAll('url("/assets/fonts/', 'url("fonts/');
    write("assets/" + name, data);
  }
  write("assets/static.css", read("src/static-demo/static.css"));
  write("robots.txt", "User-agent: *\nDisallow: /\n");
  write(".nojekyll", "");
  return outDir;
}

if (main) {
  const out = await buildStatic();
  console.log("Static demo built in " + out);
}
