const __cache = {};
function randomBytes(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return encoded(a);
}
function encoded(a) {
  return {
    toString(format = "hex") {
      if (format === "base64url") return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
    },
  };
}
function randomUUID() {
  const h = randomBytes(16).toString("hex");
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}
// Stable identifiers for fictional seed records only; not used for security.
function createHash() {
  let input = "";
  return {
    update(s) { input += s; return this; },
    digest(format) {
      const a = new Uint8Array(32);
      let state = 2166136261;
      for (let i = 0; i < input.length; i++) state = Math.imul(state ^ input.charCodeAt(i), 16777619);
      for (let i = 0; i < a.length; i++) {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        a[i] = (state >>> 0) & 255;
        state = Math.imul(state ^ (i + 1), 16777619);
      }
      return encoded(a).toString(format);
    },
  };
}
__cache["node:crypto"] = { randomBytes, randomUUID, createHash };
function __require(id) {
  if (__cache[id]) return __cache[id];
  if (!__defs[id]) throw new Error("Missing demo module: " + id);
  const exports = {};
  __cache[id] = exports;
  __defs[id](exports, __require);
  return exports;
}

const cfg = __STATIC_CONFIG__;
const { createService } = __require("src/service.mjs");
const { seedDemo } = __require("src/seed-data.mjs");
const { HttpError, escapeHtml: esc, normalizePhone, validEmail } = __require("src/settings.mjs");

const KEY = "contractor-missed-call-reviews-static-demo-v1";
const root = new URL(document.body.dataset.root, location.href);
root.search = ""; root.hash = "";
const url = (p = "") => new URL(p, root).href;
const publicUrl = root.href.replace(/\/$/, "");
const page = document.body.dataset.page;
const $ = s => document.querySelector(s);

const brand = cfg.brand;
brand.company.bookingUrl = url("booking/");
const settings = {
  mode: "demo", live: false, brand, publicUrl,
  env: { DEMO_TIME: "open" },
  ownerPhone: cfg.ownerPhone, smsPrefixes: cfg.smsPrefixes,
  dailyLimit: cfg.dailyLimit, storage: "browser",
};

let db = null, lastRaw = null, dirtyStorage = false, memoryOnly = false, resetting = false;
const empty = () => ({ version: 1, generation: randomUUID(), kinds: {} });
function readSaved() {
  if (memoryOnly) return lastRaw;
  try { return localStorage.getItem(KEY); }
  catch { memoryOnly = true; return lastRaw; }
}
function flush() {
  if (!dirtyStorage || resetting) return;
  dirtyStorage = false;
  const raw = JSON.stringify(db);
  lastRaw = raw;
  if (!memoryOnly) {
    try { localStorage.setItem(KEY, raw); }
    catch {
      memoryOnly = true;
      showStorageWarning();
    }
  }
}
function changed() { dirtyStorage = true; }
const storage = {
  put(kind, item) {
    if (!db.kinds[kind]) db.kinds[kind] = {};
    db.kinds[kind][item.id] = structuredClone(item);
    changed();
    return structuredClone(item);
  },
  get(kind, id) {
    const item = db.kinds[kind]?.[id];
    return item ? structuredClone(item) : null;
  },
  list(kind) {
    return Object.values(db.kinds[kind] || {}).map(v => structuredClone(v))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  },
  clear() { db.kinds = {}; changed(); },
  close() {},
};
const customers = [
  ["Jordan Reyes", "Air conditioning repair", "Hi, my air conditioner stopped cooling. Can someone come out today?"],
  ["Casey Brooks", "Faucet repair", "Hi, my kitchen faucet is leaking. Could you send a plumber?"],
  ["Sam Parker", "Drain cleaning", "Hi, my bathroom drain is clogged. Do you have an appointment available?"],
  ["Riley Chen", "Furnace tune-up", "Hi, I'd like to schedule a furnace tune-up this week."],
  ["Morgan Ellis", "Water heater replacement", "Hi, could I get a quote for a new water heater?"],
];
function makeTourCustomer(index) {
  const c = customers[index % customers.length];
  const phone = "+1555555" + String(180 + (index % 20)).padStart(4, "0");
  // After exhausting the reserved fictional numbers, use additional 555 numbers.
  const actual = index < 20 ? phone : "+1555556" + String(index % 10000).padStart(4, "0");
  return {
    name: c[0] + (index >= customers.length ? " " + (Math.floor(index / customers.length) + 1) : ""),
    service: c[1], suggestion: c[2], phone: actual,
    email: c[0].toLowerCase().replace(/[^a-z]+/g, ".") + (index >= customers.length ? index : "") + "@example.com",
    threadId: null, jobId: null, called: false,
  };
}
function seed() {
  db = empty();
  seedDemo(storage, settings, new Date());
  storage.put("meta", { id: "tour", customers: [makeTourCustomer(0)], current: 0 });
  changed(); flush();
}
function parse(raw) {
  try {
    const value = JSON.parse(raw);
    return value && value.version === 1 && value.kinds && typeof value.kinds === "object" ? value : null;
  } catch { return null; }
}
function sync() {
  if (memoryOnly || resetting) return;
  if (dirtyStorage) flush();
  const raw = readSaved();
  if (db && raw === lastRaw) return;
  const parsed = raw ? parse(raw) : null;
  if (parsed) { db = parsed; lastRaw = raw; }
  else seed();
}
sync();

const provider = {
  name: "console",
  async send() { return { id: "demo-" + randomUUID() }; },
};
const service = createService({
  settings, storage,
  providers: { sms: provider, email: provider },
  logger: { log() {}, error(...args) { console.error(...args); } },
});
service.recover();

let chain = Promise.resolve();
function run(fn) {
  const task = chain.then(async () => {
    if (resetting) throw new Error("The demo is resetting.");
    sync();
    try {
      const result = await fn();
      await service.idle();
      return result;
    } finally { flush(); }
  });
  chain = task.catch(() => {});
  return task;
}

async function route(route, method, body) {
  const pathname = route.pathname;
  if (method === "GET") {
    if (pathname === "/api/state") {
      service.kick();
      await service.idle();
      return [200, service.snapshot(route.searchParams.get("period") === "all" ? "all" : "month")];
    }
    throw new HttpError(404, "Not available in this browser demo.");
  }
  if (method !== "POST") throw new HttpError(405, "Method not allowed.");
  if (pathname === "/api/logout") return [200, { ok: true }];
  if (pathname === "/api/jobs") {
    const r = service.createJob(body, "dashboard", body.status !== "open");
    return [r.duplicate ? 200 : 201, { ok: true, id: r.job.id, duplicate: r.duplicate }];
  }
  if (pathname === "/api/jobs/import") return [200, service.importCsv(body.csv, body.preview !== false)];
  if (pathname === "/api/preferences") return [200, { preferences: service.updatePreferences(body) }];
  if (pathname === "/api/simulate") return [200, service.simulate(body)];
  if (pathname === "/api/suppressions") {
    const channel = body.channel;
    if (!["sms", "email"].includes(channel)) throw new HttpError(400, "Choose sms or email.");
    const value = channel === "sms" ? normalizePhone(body.value) : String(body.value || "").trim().toLowerCase();
    if (!value || (channel === "email" && !validEmail(value))) throw new HttpError(400, "Invalid contact.");
    service.suppress(channel, value, true, "Recorded by owner");
    return [200, { ok: true }];
  }
  let m = pathname.match(/^\/api\/threads\/([a-f0-9-]+)\/(reply|read)$/);
  if (m) {
    if (m[2] === "read") { service.markRead(m[1]); return [200, { ok: true }]; }
    const sent = service.reply(m[1], body);
    await service.idle();
    const current = storage.get("messages", sent.id);
    return [201, { ok: true, status: current.status, error: current.error }];
  }
  m = pathname.match(/^\/api\/jobs\/([a-f0-9-]+)\/(complete|resolve)$/);
  if (m) {
    if (m[2] === "resolve") { service.resolveFeedback(m[1]); return [200, { ok: true }]; }
    const r = service.completeJob(m[1], body);
    return [200, { ok: true, duplicate: r.duplicate }];
  }
  m = pathname.match(/^\/api\/messages\/([a-f0-9-]+)\/retry$/);
  if (m) { service.retry(m[1]); return [200, { ok: true }]; }
  m = pathname.match(/^\/api\/calls\/([^/]+)\/recover$/);
  if (m) { service.markRecovered(decodeURIComponent(m[1])); return [200, { ok: true }]; }
  throw new HttpError(404, "Not available in this browser demo.");
}

// All dashboard requests are handled locally. Other fetch requests are rejected.
window.fetch = async (input, options = {}) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = String(options.method || (typeof input === "object" && input && input.method) || "GET").toUpperCase();
  try {
    if (!/^\/api\//.test(raw)) throw new TypeError("Network requests are disabled in this demo.");
    const r = new URL(raw, location.origin);
    const body = options.body ? JSON.parse(options.body) : {};
    const [status, data] = await run(async () => {
      const result = await route(r, method, body);
      await service.idle();
      return result;
    });
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  } catch (e) {
    if (e instanceof TypeError && !/^\/api\//.test(raw)) throw e;
    return new Response(JSON.stringify({ error: e.message || "Demo error", ...(e.details ? { details: e.details } : {}) }), {
      status: e.status || 500, headers: { "Content-Type": "application/json" },
    });
  }
};

function showStorageWarning() {
  if ($("#sd-storage-warning")) return;
  const p = document.createElement("p");
  p.id = "sd-storage-warning";
  p.className = "sd-warning";
  p.textContent = "This browser cannot save demo data. Changes will last only while this page is open.";
  document.body.prepend(p);
}
if (memoryOnly) showStorageWarning();

$("#sd-reset").addEventListener("click", () => {
  const go = async () => {
    resetting = true;
    try {
      if (!memoryOnly) localStorage.removeItem(KEY);
    } catch {}
    resetting = false;
    seed();
    resetting = true;
    location.href = url("");
  };
  chain.then(go);
});

const header = $("#sd-header");
function sizeHeader() {
  document.documentElement.style.setProperty("--sd-header-height", header.offsetHeight + "px");
}
sizeHeader();
if (window.ResizeObserver) new ResizeObserver(sizeHeader).observe(header);
window.addEventListener("resize", sizeHeader);

// Keep visitors inside the static demo.
document.addEventListener("click", event => {
  const a = event.target.closest("a[href]");
  if (!a) return;
  flush();
  const target = new URL(a.href, location.href);
  const internal = target.origin === root.origin && (target.pathname === root.pathname || target.pathname.startsWith(root.pathname));
  if (!internal) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

document.addEventListener("submit", event => event.preventDefault(), true);
window.addEventListener("pagehide", flush);
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

const money = n => new Intl.NumberFormat("en-US", { style: "currency", currency: brand.currency, maximumFractionDigits: 0 }).format(n);
const fmtTime = v => new Intl.DateTimeFormat("en-US", {
  timeZone: brand.timezone, hour: "numeric", minute: "2-digit",
}).format(new Date(v));
function phone(v) {
  const d = String(v || "").replace(/\D/g, "");
  const n = d.length === 11 && d[0] === "1" ? d.slice(1) : d;
  return n.length === 10 ? "(" + n.slice(0, 3) + ") " + n.slice(3, 6) + "-" + n.slice(6) : String(v || "");
}
function linkify(text) {
  // Escape first, then turn only this demo's own URLs into links.
  return String(text || "").split(/(https?:\/\/[^\s]+)/g).map((part, i) => {
    if (i % 2 === 1) {
      let clean = part.replace(/[.,!?]+$/, "");
      try {
        const u = new URL(clean);
        if (u.origin === root.origin && u.pathname.startsWith(root.pathname)) {
          const label = u.pathname === new URL(url("review/")).pathname ? "Rate your experience" :
            u.pathname === new URL(url("booking/")).pathname ? "booking page" : clean;
          return '<a href="' + esc(u.href) + '">' + esc(label) + "</a>" + esc(part.slice(clean.length));
        }
      } catch {}
    }
    return esc(part);
  }).join("");
}
function stats(prefix, snapshot) {
  const set = (name, value) => { const el = $("#" + prefix + "-" + name); if (el) el.textContent = value; };
  const s = snapshot.stats;
  set("recovered", String(s.recovered));
  set("revenue", money(s.estimatedRevenue));
  set("reviews", String(s.reviewsSent));
  set("rating", s.averageRating === null ? "—" : s.averageRating.toFixed(1) + " ★");
}
function tour() { return storage.get("meta", "tour"); }
function current() { const t = tour(); return t.customers[t.current]; }
function saveTour(t) { storage.put("meta", t); }
function threadOf(c) { return storage.list("threads").find(t => t.phone === c.phone) || null; }
function conversationUrl(c) {
  const t = c && threadOf(c);
  return url("dashboard/" + (t ? "?thread=" + encodeURIComponent(t.id) : "") + "#conversations");
}
function reviewUrl(job) { return url("review/?token=" + encodeURIComponent(job.token)); }

let statusText = "";
let simBusy = false;
function renderSimulator() {
  const t = tour();
  const c = t.customers[t.current];
  const th = threadOf(c);
  const job = c.jobId ? storage.get("jobs", c.jobId) : null;
  const snapshot = service.snapshot("all");
  stats("sim", snapshot);

  $("#tour-customer").innerHTML = t.customers.map((x, i) =>
    '<option value="' + i + '"' + (i === t.current ? " selected" : "") + ">" + esc(x.name) + "</option>").join("");
  $("#tour-time").value = snapshot.config.condition.scenario;
  $("#miss-call").disabled = simBusy;
  $("#miss-call").textContent = c.called ? "Miss a call from a new customer" : "Miss a call";
  $("#call-help").textContent = c.called
    ? "Each new call uses a new fictional customer. Repeat calls from the same number within " + brand.textBackCooldownMinutes + " minutes do not trigger another automatic text."
    : "Fictional caller: " + c.name + " · " + phone(c.phone);
  const status = $("#sim-status");
  status.textContent = statusText;
  status.hidden = !statusText;

  $("#phone-customer").textContent = c.name + "'s phone · " + phone(c.phone);
  const messages = th ? storage.list("messages").filter(m => m.threadId === th.id && m.audience === "customer" && m.channel === "sms").reverse() : [];
  const calls = storage.list("calls").filter(x => x.phone === c.phone);
  const events = [
    ...calls.map(x => ({ time: x.createdAt, order: 0, html: '<div class="sd-call-note">' +
      (x.status === "answered" ? "Answered call" : "Missed call to " + esc(brand.company.name)) + " · " + esc(fmtTime(x.createdAt)) + "</div>" })),
    ...messages.map(m => ({
      time: m.sentAt || m.createdAt, order: 1,
      html: m.status === "queued"
        ? '<div class="sd-msg queued"><strong>Queued for quiet hours</strong><br>' + esc(m.body) + "</div>"
        : ["skipped", "canceled", "failed"].includes(m.status)
          ? '<div class="sd-call-note">Message ' + esc(m.status) + (m.error ? ": " + esc(m.error) : "") + "</div>"
          : '<div class="sd-msg ' + (m.direction === "in" ? "customer" : "") + '" data-kind="' + esc(m.kind) + '">' + linkify(m.body) +
            '<small>' + esc(m.direction === "in" ? c.name : m.kind === "manual" ? brand.owner.name : "Automatic message") + " · " + esc(fmtTime(m.sentAt || m.createdAt)) + "</small></div>",
    })),
  ].sort((a, b) => String(a.time).localeCompare(String(b.time)) || a.order - b.order);
  const box = $("#phone-messages");
  const html = events.length ? events.map(e => e.html).join("") :
    '<div class="sd-phone-empty"><strong>No messages yet</strong><span>Click or tap “Miss a call” to see the automatic text this customer receives.</span></div>';
  if (box.innerHTML !== html) {
    box.innerHTML = html;
    box.scrollTop = box.scrollHeight;
  }
  const input = $("#customer-message");
  const opted = Boolean(storage.get("suppressions", "sms:" + c.phone)?.optedOut);
  const canReply = Boolean(th) && !opted;
  input.disabled = !canReply;
  $("#customer-send").disabled = !canReply || simBusy;
  if (!input.value && canReply && !messages.some(m => m.direction === "in")) input.value = c.suggestion;
  input.placeholder = opted ? "This customer opted out of text messages." : canReply ? "Type a customer message…" : "Miss a call first";

  const owner = $("#owner-conversation");
  owner.href = conversationUrl(c);
  setEnabledLink(owner, Boolean(th));

  if (job && job.status === "completed") {
    $("#job-description").textContent = c.service + " for " + c.name + " is complete.";
    $("#complete-job").disabled = true;
    $("#complete-job").textContent = "Job completed ✓";
  } else {
    $("#job-description").textContent = c.called
      ? c.service + " for " + c.name + ". Completing the job sends a simulated review request."
      : "Miss a call first, then complete that customer's job to send a review request.";
    $("#complete-job").disabled = !c.called || simBusy;
    $("#complete-job").textContent = "Mark job complete";
  }
  const request = $("#review-request");
  if (job && job.status === "completed") {
    const m = storage.list("messages").find(x => x.jobId === job.id && x.kind === "review");
    request.hidden = false;
    request.innerHTML = "<strong>" + (m && ["simulated", "sent"].includes(m.status) ? "Simulated review request sent" :
      "Review request: " + esc(m?.status || "not sent")) + "</strong>" +
      (m ? "<p>" + linkify(m.body) + "</p>" : "");
  } else {
    request.hidden = true;
    request.innerHTML = "";
  }
  const rating = $("#open-rating");
  const completed = job && job.status === "completed";
  rating.href = completed ? reviewUrl(job) : url("review/");
  setEnabledLink(rating, Boolean(completed));
  rating.textContent = completed && job.rating ? "View rating result →" : "Open rating page →";
  $("#rating-description").textContent = completed && job.rating
    ? c.name + " rated this job " + job.rating + " out of 5." + (job.feedback ? " Private feedback: " + job.feedback : "") +
      " Use “New customer” to try the other rating path."
    : "Choose 4 or 5 stars to see the review invitation, or 1 to 3 stars to leave private feedback.";
}
function setEnabledLink(a, enabled) {
  a.classList.toggle("sd-disabled", !enabled);
  if (enabled) { a.removeAttribute("aria-disabled"); a.removeAttribute("tabindex"); }
  else { a.setAttribute("aria-disabled", "true"); a.setAttribute("tabindex", "-1"); }
}
async function simAction(fn) {
  if (simBusy) return;
  simBusy = true;
  try {
    await run(fn);
  } catch (e) {
    statusText = e.message || "Something went wrong.";
  } finally {
    simBusy = false;
    renderSimulator();
  }
}
if (page === "simulator") {
  for (const id of ["#owner-conversation", "#open-rating"]) {
    $(id).addEventListener("click", e => {
      if ($(id).getAttribute("aria-disabled") === "true") e.preventDefault();
    });
  }
  $("#miss-call").addEventListener("click", () => simAction(async () => {
    const t = tour();
    if (t.customers[t.current].called) {
      t.customers.push(makeTourCustomer(t.customers.length));
      t.current = t.customers.length - 1;
      $("#customer-message").value = "";
    }
    const c = t.customers[t.current];
    const result = service.simulate({ action: "call", phone: c.phone, outcome: "no-answer" });
    const th = threadOf(c);
    storage.put("threads", { ...storage.get("threads", th.id), name: c.name, email: c.email });
    const job = service.createJob({
      name: c.name, phone: c.phone, email: c.email, service: c.service,
      channel: "sms", sms_consent: true,
    }, "dashboard", false).job;
    c.threadId = th.id; c.jobId = job.id; c.called = true;
    saveTour(t);
    await service.idle();
    const m = result.call.textBackId ? storage.get("messages", result.call.textBackId) : null;
    statusText = !m ? "Call missed. " + (result.call.note || "No text was sent.") :
      m.status === "queued" ? "Call missed. The automatic text is queued until quiet hours end." :
      "Call missed. An automatic text was sent to " + c.name + " in this demo.";
  }));
  $("#new-customer").addEventListener("click", () => simAction(() => {
    const t = tour();
    if (t.customers[t.current].called) {
      t.customers.push(makeTourCustomer(t.customers.length));
      t.current = t.customers.length - 1;
    }
    saveTour(t);
    $("#customer-message").value = "";
    statusText = "Ready for a call from " + t.customers[t.current].name + ".";
  }));
  $("#tour-customer").addEventListener("change", e => simAction(() => {
    const t = tour();
    t.current = Number(e.target.value);
    saveTour(t);
    $("#customer-message").value = "";
    statusText = "";
  }));
  $("#tour-time").addEventListener("change", e => simAction(() => {
    service.simulate({ action: "scenario", scenario: e.target.value });
    statusText = "";
  }));
  $("#customer-form").addEventListener("submit", e => {
    e.preventDefault();
    const body = $("#customer-message").value;
    simAction(() => {
      const c = current();
      if (!String(body).trim()) throw new Error("Enter a customer message.");
      service.simulate({ action: "sms", phone: c.phone, body });
      $("#customer-message").value = "";
      statusText = "Customer reply received. Open the owner's dashboard to answer " + c.name + ".";
    });
  });
  $("#complete-job").addEventListener("click", () => simAction(async () => {
    const c = current();
    if (!c.jobId) throw new Error("Miss a call first.");
    service.completeJob(c.jobId, { channel: "sms", sms_consent: true });
    await service.idle();
    statusText = "Job completed. Check the customer's phone for the review request.";
  }));
  renderSimulator();
}

function afterReview(c, title = "") {
  const pending = storage.list("jobs").find(j => j.status === "completed" && !j.rating);
  return '<div class="sd-after-review">' + (title ? "<p>" + esc(title) + "</p>" : "") +
    '<div class="sd-buttons">' +
    (pending ? '<a class="btn outline" href="' + esc(reviewUrl(pending)) + '" id="another-rating">Rate another job</a>' :
      '<button type="button" class="btn outline" id="create-rating">Create another review request</button>') +
    '<a class="btn outline" href="' + esc(url("simulator/")) + '">Back to phone simulator</a>' +
    '<a class="btn primary" href="' + esc(url("dashboard/")) + '">View dashboard stats</a>' +
    "</div></div>";
}

async function createSampleReview() {
  return run(() => {
    const t = tour();
    let index = t.customers.length;
    // Use an unused phone number for a separate fictional customer.
    const c = makeTourCustomer(index);
    t.customers.push(c);
    const existing = t.customers[t.current];
    if (!existing.called) t.current = t.current;
    const job = service.createJob({
      name: c.name, phone: c.phone, email: c.email, service: c.service,
      channel: "sms", sms_consent: true,
    }, "dashboard", true).job;
    c.jobId = job.id;
    c.called = true;
    saveTour(t);
    return job;
  });
}

function template(key, j) {
  const values = {
    "@@FIRSTNAME@@": j ? esc(j.name.split(/\s+/)[0]) : "",
    "@@SERVICE@@": j ? esc(j.service) : "",
    "@@RATE@@": "#rate",
    "@@FEEDBACK@@": "#feedback",
    "@@GOOGLE@@": j ? esc(url("google-review/?token=" + encodeURIComponent(j.token) + "&click=1")) : esc(url("google-review/")),
  };
  return cfg.templates[key].replace(/@@[A-Z]+@@/g, m => values[m] ?? m);
}

if (page === "review") {
  const card = $("#review-card");
  const query = new URLSearchParams(location.search);
  const sample = query.get("sample");
  let token = query.get("token");

  function showError(e) {
    card.innerHTML = "<h1>Unable to continue.</h1><p class=\"review-lead\">" + esc(e.message) + "</p>" + afterReview();
  }
  async function showReview(track = false) {
    try {
      const j = await run(() => {
        if (!token) {
          const available = storage.list("jobs").filter(x => x.status === "completed" && !x.rating);
          // Prefer the most recent customer in the guided tour when opening the generic page.
          const c = current();
          const tourJob = c.jobId && available.find(x => x.id === c.jobId);
          const pick = sample ? available[available.length - 1] : (tourJob || available[available.length - 1]);
          if (pick) token = pick.token;
        }
        return token ? service.openReview(token, track) : null;
      });
      if (!j) {
        card.innerHTML = '<p class="eyebrow">Demo only</p><h1>All jobs have been rated.</h1><p class="review-lead">Create another fictional completed job to try the rating flow again.</p>' + afterReview();
        return;
      }
      if (!token || query.get("token") !== token) {
        history.replaceState(null, "", url("review/?token=" + encodeURIComponent(token)));
      }
      const key = !j.rating ? "rate" : j.rating >= 4 ? "high" : j.feedbackAt ? "received" : "low";
      let html = template(key, j);
      if (!j.rating && sample) {
        html = html.replace('<div class="rating-stars">', '<p class="sd-sample-hint">' +
          (sample === "low" ? "For this example, choose 1, 2, or 3 stars to leave private feedback." :
            "For this example, choose 4 or 5 stars to see the placeholder review page.") + '</p><div class="rating-stars">');
      }
      if (key === "high") {
        html = '<p class="sd-rated">' + esc("★".repeat(j.rating)) + " · " + j.rating + " out of 5</p>" + html;
      }
      if (key === "low" || key === "received") {
        html = '<p class="sd-rated">Your rating: ' + j.rating + " out of 5</p>" + html;
      }
      card.innerHTML = html + (j.rating && key !== "low" ? afterReview() : "");
      document.title = "Demo — " + (!j.rating ? "How did we do?" : "Your rating") + " — " + brand.company.name;

      const form = card.querySelector("form");
      if (form) {
        form.addEventListener("submit", async e => {
          e.preventDefault();
          const buttons = [...form.querySelectorAll("button")];
          buttons.forEach(b => b.disabled = true);
          try {
            if (key === "rate") {
              const value = e.submitter?.value;
              const rated = await run(() => service.rate(token, value));
              if (rated.rating >= 4) {
                location.href = url("google-review/?token=" + encodeURIComponent(token));
                return;
              }
            } else {
              await run(() => service.feedback(token, new FormData(form).get("feedback")));
            }
            await showReview();
          } catch (err) { showError(err); }
        });
      }
    } catch (e) { showError(e); }
  }
  card.addEventListener("click", async e => {
    if (e.target.closest("#create-rating")) {
      const j = await createSampleReview();
      location.href = reviewUrl(j);
    }
  });
  showReview(true);
}

if (page === "google") {
  (async () => {
    const card = $("#review-card");
    const query = new URLSearchParams(location.search);
    try {
      const token = query.get("token");
      const j = token ? await run(() => query.get("click") ? service.googleClick(token) : service.openReview(token, false)) : null;
      card.innerHTML = template("google", j).replace('<p class="eyebrow">Demo only</p>', '<p class="eyebrow">Demo placeholder — not connected to Google</p>') +
        (j?.rating ? '<p class="sd-rated">' + esc(j.name) + " rated " + esc(j.service) + ": " + j.rating + " out of 5.</p>" : "") +
        '<div class="sd-placeholder"><strong>Placeholder Google review destination</strong><p>This page is part of the demo. It is not linked to any real business, and nothing is posted.</p></div>' +
        afterReview();
    } catch (e) {
      card.innerHTML = "<h1>Unable to continue.</h1><p>" + esc(e.message) + "</p>" + afterReview();
    }
  })();
  $("#review-card").addEventListener("click", async e => {
    if (e.target.closest("#create-rating")) {
      const j = await createSampleReview();
      location.href = reviewUrl(j);
    }
  });
}

if (page === "unsubscribe") {
  const card = $("#review-card");
  const token = new URLSearchParams(location.search).get("token");
  try {
    service.jobUnsubscribed(token);
    card.innerHTML = cfg.templates.unsubscribe.replace(/action="[^"]*"/, 'action="#unsubscribe"');
    card.querySelector("form").addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await run(() => service.unsubscribe(token));
        card.innerHTML = '<h1>You\'re unsubscribed.</h1><p class="review-lead">This change applies only to this browser demo.</p>' + afterReview();
      } catch (err) {
        card.innerHTML = "<h1>Unable to continue.</h1><p>" + esc(err.message) + "</p>" + afterReview();
      }
    });
  } catch (e) {
    card.innerHTML = "<h1>Unable to continue.</h1><p>" + esc(e.message) + "</p>" + afterReview();
  }
}

function dashboardContext() {
  if (page !== "dashboard") return;
  const context = $("#sd-next");
  const completed = storage.get("meta", "last-completed");
  if (location.hash === "#reviews" && completed) {
    const j = storage.get("jobs", completed.jobId);
    if (j) {
      const m = storage.list("messages").find(x => x.jobId === j.id && x.kind === "review");
      const html = "<div><strong>Job completed: " + esc(j.name) + " — " + esc(j.service) + "</strong>" +
        (m ? '<p><b>' + (["simulated", "sent"].includes(m.status) ? "Simulated review request: " : "Review request (" + esc(m.status) + "): ") +
          "</b>" + linkify(m.body) + "</p>" : "") + "</div>" +
        '<a class="btn primary small" href="' + esc(reviewUrl(j)) + '">Open customer rating page →</a>';
      if (context.innerHTML !== html) context.innerHTML = html;
      context.hidden = false;
      return;
    }
  }
  context.hidden = true;
}

window.StaticDemo = {
  url,
  completed(id) {
    sync();
    storage.put("meta", { id: "last-completed", jobId: id });
    flush();
    dashboardContext();
  },
};

if (page === "dashboard") {
  window.addEventListener("hashchange", () => run(dashboardContext));
  run(dashboardContext);
  // Make the links in dashboard message bubbles clickable without changing the server version.
  const view = $("#view");
  new MutationObserver(() => {
    for (const b of view.querySelectorAll(".bubble, .activity-body")) {
      if (b.dataset.linked) continue;
      b.dataset.linked = "1";
      if (b.textContent.includes(root.href)) {
        const bold = b.querySelector("strong");
        if (!bold) b.innerHTML = linkify(b.textContent);
      }
    }
  }).observe(view, { childList: true, subtree: true });
}

if (page === "landing") run(() => stats("landing", service.snapshot("all")));

window.addEventListener("storage", e => {
  if (e.key !== KEY && e.key !== null) return;
  const previous = db?.generation;
  const next = e.newValue ? parse(e.newValue) : null;
  if (!next || next.generation !== previous) {
    resetting = true;
    location.reload();
    return;
  }
  run(() => {
    if (page === "simulator") renderSimulator();
    if (page === "landing") stats("landing", service.snapshot("all"));
    if (page === "dashboard") dashboardContext();
  });
});
flush();
