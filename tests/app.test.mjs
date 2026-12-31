import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { createApp } from "../src/app.mjs";
import { loadSettings, DEMO_PASSWORD } from "../src/settings.mjs";
import { createStorage } from "../src/storage.mjs";
import { seedDemo } from "../src/seed-data.mjs";
import { isOpen } from "../src/time.mjs";

const silent = { log() {}, error() {} };
const PHONE = "+15555550190";
const liveEnv = {
  APP_MODE: "live",
  PUBLIC_BASE_URL: "https://reviews.client.example",
  GOOGLE_REVIEW_URL: "https://search.google.com/local/writereview?placeid=test",
  DASHBOARD_PASSWORD: "test-only-long-password",
  WEBHOOK_SECRET: "test-only-webhook-secret-123456789",
  OWNER_PHONE: "+15555550103",
  OWNER_EMAIL: "owner@example.com",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "test-twilio-token",
  TWILIO_FROM_NUMBER: "+15555550100",
  RESEND_API_KEY: "test-resend",
  EMAIL_FROM: "messages@example.com",
};

async function setup(t, extra = {}, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "missed-call-reviews-"));
  const settings = loadSettings({ DATA_DIR: dir, WEBHOOK_SECRET: "demo-test-secret", ...extra });
  let time = new Date("2027-01-05T16:00:00Z"); // Tuesday, 10:00 AM in Chicago.
  const sent = [];
  let failNext = null;
  const provider = (channel) => ({
    name: settings.live ? (channel === "sms" ? "twilio" : "resend") : "console",
    async send(m) {
      if (failNext && m.audience === "customer") {
        const error = failNext; failNext = null; throw new Error(error);
      }
      sent.push(structuredClone(m));
      return { id: randomUUID() };
    },
  });
  const app = await createApp(settings, {
    logger: silent, clock: () => new Date(time), autoStart: false,
    providers: options.providers || { sms: provider("sms"), email: provider("email") },
    fetchImpl: options.fetchImpl,
  });
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + app.server.address().port;
  let closed = false;
  const close = async () => {
    if (!closed) { closed = true; await app.close(); }
  };
  t.after(async () => { await close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const auth = "Basic " + Buffer.from(settings.username + ":" + settings.password).toString("base64");
  async function req(route, { method = "GET", body, authenticated = true, headers = {} } = {}) {
    const r = await fetch(base + route, {
      method, redirect: "manual",
      headers: {
        ...(authenticated ? { Authorization: auth } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json", "X-Requested-With": "reviews-dashboard" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  }
  async function post(route, body = {}, opts = {}) {
    const r = await req(route, { method: "POST", body, ...opts });
    await app.service.idle();
    return r;
  }
  async function form(route, body, headers = {}) {
    const r = await fetch(base + route, {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(body),
    });
    await app.service.idle();
    return r;
  }
  async function twilio(route, body, valid = true) {
    const p = { AccountSid: liveEnv.TWILIO_ACCOUNT_SID, ...body };
    const data = settings.publicUrl + route +
      Object.keys(p).sort().map(k => k + p[k]).join("");
    const signature = createHmac("sha1", liveEnv.TWILIO_AUTH_TOKEN).update(data).digest("base64");
    return form(route, p, { "X-Twilio-Signature": valid ? signature : "invalid" });
  }
  async function tick(next) {
    if (next) time = new Date(next);
    await app.service.kick();
    await app.service.idle();
  }
  async function job(extra = {}) {
    const r = await post("/webhook/jobs", {
      id: randomUUID(), name: "Alex Morgan", phone: PHONE, email: "alex@example.com",
      service: "Plumbing repairs", sms_consent: true, email_consent: true, ...extra,
    }, { headers: { "X-Webhook-Secret": settings.webhookSecret } });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.data));
    return app.storage.get("jobs", r.data.id);
  }
  async function state() { return (await req("/api/state?period=all")).data; }
  return {
    app, settings, dir, sent, req, post, form, twilio, tick, job, state, close,
    fail(message = "Provider unavailable") { failNext = message; },
  };
}

test("protects dashboard, login, private assets, and mutations", async t => {
  const h = await setup(t);
  assert.equal((await h.req("/dashboard", { authenticated: false })).status, 302);
  assert.equal((await h.req("/api/state", { authenticated: false })).status, 401);
  assert.equal((await h.req("/assets/dashboard.js", { authenticated: false })).status, 401);
  assert.equal((await h.req("/simulator", { authenticated: false })).status, 302);
  const bad = await h.post("/api/login", { username: "owner", password: "wrong" }, { authenticated: false });
  assert.equal(bad.status, 401);
  const good = await h.post("/api/login", { username: "owner", password: DEMO_PASSWORD }, { authenticated: false });
  assert.equal(good.status, 200);
  const cookie = good.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.equal((await h.req("/api/state", { authenticated: false, headers: { Cookie: cookie.split(";")[0] } })).status, 200);
  const csrf = await h.post("/api/simulate", { action: "call", phone: PHONE }, { headers: { "X-Requested-With": "" } });
  assert.equal(csrf.status, 403);
  const cross = await h.post("/api/simulate", { action: "call", phone: PHONE }, { headers: { Origin: "https://evil.example" } });
  assert.equal(cross.status, 403);
});

test("forwards calls and texts back missed callers once, capturing two-way conversations", async t => {
  const h = await setup(t, liveEnv);
  const incoming = await h.twilio("/webhooks/twilio/voice", { CallSid: "CA1", From: PHONE });
  assert.equal(incoming.status, 200);
  const body = await incoming.text();
  assert.match(body, /<Dial timeout="20"/);
  assert.match(body, /\+15555550103<\/Number>/);
  assert.equal(h.sent.length, 0);

  const result = await h.twilio("/webhooks/twilio/voice/result?call=CA1", { CallSid: "CA1", DialCallStatus: "no-answer" });
  assert.equal(result.status, 200);
  await h.twilio("/webhooks/twilio/voice/leg?call=CA1", { CallSid: "CAchild", ParentCallSid: "CA1", CallStatus: "no-answer" });
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 1);
  assert.match(h.sent.find(m => m.kind === "textback").body, /Sorry we missed you, what can we help with\? Reply here or book:/);
  assert.ok(h.sent.some(m => m.audience === "owner"));

  for (let i = 0; i < 2; i++) {
    await h.twilio("/webhooks/twilio/sms", { MessageSid: "SM1", From: PHONE, Body: "My sink is leaking." });
  }
  let s = await h.state();
  assert.equal(s.messages.filter(m => m.direction === "in").length, 1);
  assert.equal(s.stats.recovered, 1);
  assert.equal(s.stats.estimatedRevenue, 450);
  const reply = await h.post("/api/threads/" + s.threads[0].id + "/reply", { body: "We can come at 2 PM." });
  assert.equal(reply.status, 201);
  assert.ok(h.sent.some(m => m.kind === "manual" && m.body === "We can come at 2 PM."));

  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA2", From: PHONE });
  await h.twilio("/webhooks/twilio/voice/result?call=CA2", { CallSid: "CA2", DialCallStatus: "busy" });
  s = await h.state();
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 1);
  assert.match(s.calls.find(c => c.id === "CA2").note, /contacted recently/);
});

test("does not text answered calls and handles callers who hang up", async t => {
  const h = await setup(t, liveEnv);
  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA1", From: PHONE });
  await h.twilio("/webhooks/twilio/voice/status", { CallSid: "CA1", CallStatus: "completed" });
  await h.twilio("/webhooks/twilio/voice/leg?call=CA1", { CallSid: "child", CallStatus: "completed" });

  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA2", From: "+15555550191" });
  await h.twilio("/webhooks/twilio/voice/leg?call=CA2", { CallSid: "child2", CallStatus: "canceled" });

  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA3", From: "+15555550192" });
  await h.twilio("/webhooks/twilio/voice/status", { CallSid: "CA3", CallStatus: "completed" });
  await h.tick("2027-01-05T16:00:09Z");

  const s = await h.state();
  assert.equal(s.calls.find(c => c.id === "CA1").status, "answered");
  assert.equal(s.calls.find(c => c.id === "CA2").status, "missed");
  assert.equal(s.calls.find(c => c.id === "CA3").status, "missed");
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 2);
});

test("optional call screening treats voicemail as unanswered", async t => {
  const h = await setup(t, { ...liveEnv, SCREEN_CALLS: "true" });
  const r = await h.twilio("/webhooks/twilio/voice", { CallSid: "CA1", From: PHONE });
  assert.match(await r.text(), /voice\/screen/);
  const screen = await h.twilio("/webhooks/twilio/voice/screen?call=CA1", { CallSid: "child" });
  assert.match(await screen.text(), /Press 1/);
  await h.twilio("/webhooks/twilio/voice/leg?call=CA1", { CallSid: "child", CallStatus: "completed" });
  assert.equal((await h.state()).calls[0].status, "missed");

  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA2", From: PHONE });
  await h.twilio("/webhooks/twilio/voice/accept?call=CA2", { CallSid: "child", Digits: "1" });
  await h.twilio("/webhooks/twilio/voice/leg?call=CA2", { CallSid: "child", CallStatus: "completed" });
  assert.equal(h.app.storage.get("calls", "CA2").status, "answered");
});

test("handles after-hours calls and anonymous callers", async t => {
  const h = await setup(t, liveEnv);
  await h.tick("2027-01-06T00:30:00Z"); // 6:30 PM Chicago
  const r = await h.twilio("/webhooks/twilio/voice", { CallSid: "CA1", From: PHONE });
  assert.doesNotMatch(await r.text(), /<Dial/);
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 1);
  assert.match(h.sent.find(m => m.kind === "textback").body, /closed right now/);
  await h.twilio("/webhooks/twilio/voice", { CallSid: "CA2", From: "anonymous" });
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 1);
});

test("rejects unsigned Twilio requests and disables simulator in live mode", async t => {
  const h = await setup(t, liveEnv);
  assert.equal((await h.twilio("/webhooks/twilio/voice", { CallSid: "CA1", From: PHONE }, false)).status, 403);
  assert.equal((await h.post("/api/simulate", { action: "call", phone: PHONE })).status, 403);
  assert.equal((await h.req("/simulator")).status, 404);
  assert.equal((await h.post("/webhook/jobs", { id: "x" })).status, 401);
});

test("sends review requests and supports high and low rating paths", async t => {
  const h = await setup(t, liveEnv);
  const high = await h.job({ channel: "both" });
  assert.deepEqual(h.sent.filter(m => m.kind === "review").map(m => m.channel).sort(), ["email", "sms"]);
  assert.equal((await h.state()).stats.clicked, 0);
  const page = await h.req("/r/" + high.token, { authenticated: false });
  assert.equal(page.status, 200);
  assert.match(page.data, /How did we do/);
  const highResult = await h.form("/r/" + high.token + "/rate", { rating: "5" });
  assert.equal(highResult.status, 303);
  assert.equal(highResult.headers.get("location"), liveEnv.GOOGLE_REVIEW_URL);
  assert.equal((await h.form("/r/" + high.token + "/rate", { rating: "1" })).status, 409);

  const low = await h.job({ phone: "+15555550191" });
  const lowResult = await h.form("/r/" + low.token + "/rate", { rating: "2" });
  assert.equal(lowResult.status, 303);
  assert.equal(lowResult.headers.get("location"), "/r/" + low.token);
  assert.equal((await h.form("/r/" + low.token + "/feedback", { feedback: "<script>unsafe</script> Arrived late" })).status, 303);
  const lowPage = await h.req("/r/" + low.token, { authenticated: false });
  assert.match(lowPage.data, /private feedback was sent/);
  const s = await h.state();
  assert.match(s.jobs.find(j => j.id === low.id).feedback, /Arrived late/);
  assert.equal(s.stats.reviewsSent, 2);
  assert.equal(s.stats.clicked, 2);
  assert.equal(s.stats.rated, 2);
  assert.ok(h.sent.some(m => m.audience === "owner" && /Private feedback/.test(m.body)));

  const duplicate = await h.post("/webhook/jobs", {
    id: high.externalId, name: "Alex Morgan", phone: PHONE,
  }, { headers: { Authorization: "Bearer " + liveEnv.WEBHOOK_SECRET } });
  assert.equal(duplicate.data.duplicate, true);
});

test("completes open dashboard jobs and imports CSV safely", async t => {
  const h = await setup(t);
  const created = await h.post("/api/jobs", { name: "Jamie Lee", email: "jamie@example.com", status: "open" });
  assert.equal(created.status, 201);
  assert.equal(h.sent.length, 0);
  const completed = await h.post("/api/jobs/" + created.data.id + "/complete", { channel: "email", email_consent: true });
  assert.equal(completed.status, 200);
  await h.post("/api/jobs/" + created.data.id + "/complete", { channel: "email", email_consent: true });
  assert.equal(h.sent.filter(m => m.kind === "review").length, 1);

  const header = 'id,name,phone,email,service,channel,sms_consent,email_consent';
  const row1 = 'a1,"Morgan, Alex",+15555550190,,Repair,sms,true,false';
  const row2 = 'a2,Sam,+15555550191,sam@example.com,"Said ""thanks""",email,false,true';
  const valid = [header, row1, row2, ''].join('\r\n');
  const csv = valid + 'a3,Duplicate,invalid,,Repair,sms,true,false\r\n';
  // An invalid row prevents any partial import.
  assert.equal((await h.post("/api/jobs/import", { csv, preview: false })).status, 400);
  const preview = await h.post("/api/jobs/import", { csv: valid, preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.rows[0].name, "Morgan, Alex");
  assert.equal((await h.state()).jobs.length, 1);
  const imported = await h.post("/api/jobs/import", { csv: valid + valid.split("\r\n")[1] + "\r\n", preview: false });
  assert.equal(imported.data.imported, 2);
  assert.equal(imported.data.duplicates, 1);
  const again = await h.post("/api/jobs/import", { csv: valid, preview: false });
  assert.equal(again.data.imported, 0);
});

test("requires recorded consent and enforces SMS and email opt-outs", async t => {
  const h = await setup(t);
  await h.job({ sms_consent: false, email_consent: false, channel: "both" });
  assert.equal(h.sent.filter(m => m.audience === "customer").length, 0);

  const j = await h.job({ channel: "both" });
  const thread = (await h.state()).threads[0];
  await h.post("/api/simulate", { action: "sms", phone: PHONE, body: "STOP" });
  assert.equal((await h.post("/api/threads/" + thread.id + "/reply", { body: "Hello" })).status, 409);
  await h.post("/api/simulate", { action: "call", phone: "+15555550190", outcome: "busy" });
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 0);

  await h.req("/unsubscribe/" + j.token, { authenticated: false });
  assert.equal((await h.state()).suppressions.length, 1, "opening unsubscribe link must not unsubscribe");
  await h.form("/unsubscribe/" + j.token, { "List-Unsubscribe": "One-Click" });
  assert.equal((await h.state()).suppressions.length, 2);

  await h.tick("2027-01-09T16:00:00Z");
  assert.equal(h.sent.filter(m => m.kind === "reminder").length, 0);

  await h.post("/api/simulate", { action: "sms", phone: PHONE, body: "START" });
  assert.equal((await h.post("/api/threads/" + thread.id + "/reply", { body: "Hello again" })).status, 201);
  assert.equal((await h.state()).suppressions.length, 1);
});

test("sends only one reminder after the configured delay and skips rated jobs", async t => {
  const h = await setup(t, { REVIEW_REMINDER_DAYS: "2" });
  const pending = await h.job();
  const rated = await h.job({ phone: "+15555550191" });
  await h.form("/r/" + rated.token + "/rate", { rating: "4" });
  await h.tick("2027-01-07T15:59:00Z");
  assert.equal(h.sent.filter(m => m.kind === "reminder").length, 0);
  await h.tick("2027-01-07T16:00:00Z");
  await h.tick("2027-01-10T16:00:00Z");
  const reminders = h.sent.filter(m => m.kind === "reminder");
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].jobId, pending.id);
});

test("defers customer messages during local quiet hours and checks opt-outs before delivery", async t => {
  const h = await setup(t);
  await h.tick("2027-01-06T03:00:00Z"); // 9 PM Chicago
  await h.post("/api/simulate", { action: "call", phone: PHONE });
  await h.job({ phone: "+15555550191", channel: "both" });
  let s = await h.state();
  assert.equal(h.sent.filter(m => m.audience === "customer").length, 0);
  assert.equal(s.stats.queued, 3);
  assert.ok(h.sent.some(m => m.audience === "owner"));
  assert.equal(s.messages.find(m => m.kind === "textback").scheduledAt, "2027-01-06T14:00:00.000Z");

  await h.post("/api/simulate", { action: "sms", phone: PHONE, body: "STOP" });
  await h.tick("2027-01-06T14:00:00.000Z");
  s = await h.state();
  assert.equal(s.stats.queued, 0);
  assert.equal(h.sent.filter(m => m.audience === "customer").length, 2);
  assert.equal(h.sent.filter(m => m.kind === "textback").length, 0);

  // Daylight saving begins March 14, 2027.
  await h.tick("2027-03-14T02:00:00Z"); // March 13, 8 PM CST
  await h.job({ phone: "+15555550192" });
  s = await h.state();
  assert.equal(s.messages[0] && h.app.storage.list("messages").find(m => m.status === "queued").scheduledAt,
    "2027-03-14T13:00:00.000Z");
});

test("records delivery failures and permits retry; updates dashboard settings", async t => {
  const h = await setup(t);
  h.fail();
  await h.job();
  let s = await h.state();
  const failed = s.messages.find(m => m.status === "failed");
  assert.ok(failed);
  assert.equal((await h.post("/api/messages/" + failed.id + "/retry")).status, 200);
  assert.equal(h.sent.filter(m => m.kind === "review").length, 1);

  await h.post("/api/simulate", { action: "call", phone: PHONE });
  await h.post("/api/simulate", { action: "sms", phone: PHONE, body: "Please call me." });
  assert.equal((await h.post("/api/preferences", { averageJobValue: 800, estimatedConversionPercent: 50 })).status, 200);
  assert.equal((await h.state()).stats.estimatedRevenue, 400);
  assert.equal((await h.post("/api/preferences", { averageJobValue: -1 })).status, 400);
  assert.equal((await h.post("/api/preferences", { quietStart: "25:00" })).status, 400);
});

test("uses real provider adapters with mocked HTTP responses", async t => {
  const requests = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { createProviders } = await import("../src/providers.mjs");
  const settings = loadSettings({ ...liveEnv, DATA_DIR: dir });
  const p = createProviders(settings, {
    logger: silent,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(JSON.stringify({ sid: "SM123", id: "email123" }), { status: 200 });
    },
  });
  await p.sms.send({ to: PHONE, body: "Hello" });
  await p.email.send({ to: "alex@example.com", subject: "Review", body: "Hello", unsubscribeUrl: "https://client.example/unsubscribe/x" });
  assert.match(requests[0].url, /api.twilio.com/);
  assert.equal(new URLSearchParams(requests[0].options.body).get("From"), liveEnv.TWILIO_FROM_NUMBER);
  assert.match(requests[1].url, /api.resend.com/);
  assert.equal(JSON.parse(requests[1].options.body).to[0], "alex@example.com");
});

for (const kind of ["sqlite", "json"]) {
  test(kind + " storage persists fictional seed data and separates demo from live", async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storage-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const demo = loadSettings({ STORAGE: kind, DATA_DIR: dir });
    let store = await createStorage(demo);
    assert.equal(seedDemo(store, demo), 19);
    assert.equal(seedDemo(store, demo), 0);
    store.close();
    store = await createStorage(demo);
    assert.equal(store.list("calls").length, 8);
    for (const thread of store.list("threads")) assert.match(thread.phone, /^\+1555555/);
    store.close();

    const live = loadSettings({ ...liveEnv, STORAGE: kind, DATA_DIR: dir });
    store = await createStorage(live);
    assert.equal(store.list("calls").length, 0);
    assert.throws(() => seedDemo(store, live), /disabled/);
    store.close();
  });
}

test("validates configuration and business hours", () => {
  assert.throws(() => loadSettings({ SMS_PROVIDER: "twilio" }), /Demo mode/);
  assert.throws(() => loadSettings({ APP_MODE: "live" }), /DASHBOARD_PASSWORD/);
  assert.throws(() => loadSettings({ ...liveEnv, SEED_DEMO_DATA: "true" }), /SEED_DEMO_DATA/);
  assert.throws(() => loadSettings({ ...liveEnv, GOOGLE_REVIEW_URL: "javascript:alert(1)" }), /GOOGLE_REVIEW_URL/);
  const s = loadSettings({});
  assert.equal(isOpen(new Date("2027-01-03T16:00:00Z"), s.brand), false); // Sunday
  assert.equal(isOpen(new Date("2027-01-04T16:00:00Z"), s.brand), true);
});
