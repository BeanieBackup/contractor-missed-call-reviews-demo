import { randomUUID, randomBytes } from "node:crypto";
import { HttpError, normalizePhone, validEmail, escapeHtml as xml, numeric, validTime } from "./settings.mjs";
import { isOpen, isQuiet, quietEndTime, localParts } from "./time.mjs";
import { parseCsv } from "./csv.mjs";

const STOP = new Set(["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "END", "QUIT", "CANCEL", "REVOKE", "OPTOUT",
  "OPT OUT", "STOP TEXTING", "STOP TEXTING ME", "REMOVE ME"]);
const START = new Set(["START", "UNSTOP"]);
const HELP = new Set(["HELP", "INFO"]);
const ACCEPTED = new Set(["sent", "simulated"]);
const MISSED = new Set(["busy", "no-answer", "failed", "canceled"]);

function field(value, name, max = 200, required = false) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string" && typeof value !== "number") throw new HttpError(400, name + " must be text.");
  const s = String(value).trim();
  if (required && !s) throw new HttpError(400, name + " is required.");
  if (s.length > max) throw new HttpError(400, name + " must be at most " + max + " characters.");
  return s;
}

function consent(value, name) {
  if (value === true || value === 1) return true;
  if ([false, 0, undefined, null, ""].includes(value)) return false;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "yes", "y", "1"].includes(v)) return true;
    if (["false", "no", "n", "0"].includes(v)) return false;
  }
  throw new HttpError(400, name + " must be true or false.");
}

function object(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Expected an object.");
  return body;
}

export function createService({ settings, storage, providers, logger = console, clock = () => new Date() }) {
  const brand = settings.brand;
  let worker = null, dirty = false, closed = false;

  const now = () => new Date(clock());
  const iso = () => now().toISOString();
  const save = (kind, item) => storage.put(kind, item);
  const list = (kind) => storage.list(kind);

  function need(kind, id) {
    const item = storage.get(kind, id);
    if (!item) throw new HttpError(404, "Record not found.");
    return item;
  }

  function defaults() {
    return {
      averageJobValue: brand.averageJobValue,
      estimatedConversionPercent: brand.estimatedConversionPercent,
      reviewReminderDays: brand.reviewReminderDays,
      quietEnabled: brand.quietHours.enabled,
      quietStart: brand.quietHours.start,
      quietEnd: brand.quietHours.end,
    };
  }
  function prefs() {
    const saved = storage.get("meta", "preferences");
    return { ...defaults(), ...(saved?.values || {}) };
  }
  function quietConfig() {
    const p = prefs();
    return { enabled: p.quietEnabled, start: p.quietStart, end: p.quietEnd };
  }
  function scenario() {
    if (settings.live) return "auto";
    return storage.get("meta", "demo")?.scenario || settings.env.DEMO_TIME || "auto";
  }
  function condition() {
    const sc = scenario();
    if (sc === "open") return { open: true, quiet: false, scenario: sc };
    if (sc === "after-hours") return { open: false, quiet: false, scenario: sc };
    if (sc === "quiet") return { open: false, quiet: true, scenario: sc };
    const d = now();
    return {
      open: isOpen(d, brand),
      quiet: isQuiet(d, brand.timezone, quietConfig()),
      scenario: "auto",
    };
  }
  function nextAllowed() {
    const d = now();
    const q = quietConfig();
    if (isQuiet(d, brand.timezone, q)) return quietEndTime(d, brand.timezone, q).toISOString();
    // Simulated quiet hours while the real clock is outside quiet hours.
    return new Date(d.getTime() + 60000).toISOString();
  }

  function render(template, values = {}) {
    const name = values.name || "";
    const all = {
      firstName: name ? name.split(/\s+/)[0] : "there",
      name,
      service: values.service || "your service",
      company: brand.company.name,
      phone: brand.company.phone,
      email: brand.company.email,
      bookingUrl: brand.company.bookingUrl,
      ...values,
    };
    if (!("firstName" in values)) all.firstName = name ? name.split(/\s+/)[0] : "there";
    return template.replace(/\{(\w+)\}/g, (m, k) => Object.hasOwn(all, k) ? String(all[k]) : m);
  }

  function optedOut(channel, to) {
    if (!to) return false;
    return Boolean(storage.get("suppressions", channel + ":" + normalizeAddress(channel, to))?.optedOut);
  }
  function normalizeAddress(channel, to) {
    return channel === "email" ? String(to).toLowerCase() : String(to);
  }

  function suppress(channel, address, opted, reason) {
    const value = normalizeAddress(channel, address);
    const id = channel + ":" + value;
    const previous = storage.get("suppressions", id);
    save("suppressions", {
      id, channel, value, optedOut: opted, reason,
      createdAt: previous?.createdAt || iso(), updatedAt: iso(),
    });
    if (opted) {
      for (const m of list("messages")) {
        if (m.audience === "customer" && m.direction === "out" && m.channel === channel &&
            normalizeAddress(channel, m.to) === value && ["queued", "failed"].includes(m.status)) {
          save("messages", { ...m, status: "canceled", error: "Customer opted out." });
        }
      }
    }
  }

  function threadFor(phone, name = "", email = "") {
    if (!phone) return null;
    let t = list("threads").find((x) => x.phone === phone);
    if (!t) {
      t = { id: randomUUID(), phone, name, email, unread: 0, createdAt: iso(), updatedAt: iso() };
      return save("threads", t);
    }
    if ((name && t.name !== name) || (email && t.email !== email)) {
      t = save("threads", { ...t, name: name || t.name, email: email || t.email });
    }
    return t;
  }

  function touch(threadId) {
    if (!threadId) return;
    const t = storage.get("threads", threadId);
    if (t) save("threads", { ...t, updatedAt: iso() });
  }

  function enqueue({ audience = "customer", channel, to, body, subject = "", kind,
    threadId = null, jobId = null, callId = null, unsubscribeUrl = "" }) {
    const t = iso();
    let status = "queued", error = "";
    const provider = providers[channel];
    if (!provider || provider.disabled) { status = "skipped"; error = "Channel is disabled."; }
    else if (!to) { status = "skipped"; error = "No recipient."; }
    else if (audience === "customer" && optedOut(channel, to)) { status = "canceled"; error = "Customer opted out."; }
    else if (channel === "sms" && !settings.smsPrefixes.some((p) => to.startsWith(p))) {
      status = "skipped"; error = "Phone number is outside SMS_ALLOWED_PREFIXES.";
    }
    const m = {
      id: randomUUID(), audience, channel, direction: "out", kind, to, body, subject,
      threadId, jobId, callId, unsubscribeUrl, status, error,
      createdAt: t, scheduledAt: t, sentAt: null, externalId: "", attempts: 0,
    };
    if (status === "queued" && shouldDefer(m)) m.scheduledAt = nextAllowed();
    save("messages", m);
    touch(threadId);
    return m;
  }

  function shouldDefer(m) {
    if (m.audience !== "customer") return false;
    if (m.kind === "textback" && brand.immediateTextBackDuringQuietHours) return false;
    return condition().quiet;
  }

  function notify(text, subject) {
    const n = brand.ownerNotifications;
    if (["both", "sms"].includes(n)) {
      enqueue({ audience: "owner", channel: "sms", to: settings.ownerPhone, body: text.slice(0, 1500), kind: "notification" });
    }
    if (["both", "email"].includes(n)) {
      enqueue({ audience: "owner", channel: "email", to: brand.owner.email,
        body: text + "\n\nDashboard: " + settings.publicUrl + "/dashboard",
        subject: brand.company.name + " — " + subject, kind: "notification" });
    }
  }

  const endpoint = (p) => settings.publicUrl + p;
  function twiml(inner = "") {
    return '<?xml version="1.0" encoding="UTF-8"?><Response>' + inner + "</Response>";
  }
  const say = (text) => "<Say>" + xml(text) + "</Say>";

  function callResponse(call) {
    if (call.status === "ringing") {
      const id = encodeURIComponent(call.id);
      let numberAttrs = ' statusCallback="' + xml(endpoint("/webhooks/twilio/voice/leg?call=" + id)) +
        '" statusCallbackEvent="answered completed"';
      if (call.screened) numberAttrs += ' url="' + xml(endpoint("/webhooks/twilio/voice/screen?call=" + id)) + '" method="POST"';
      return twiml('<Dial timeout="' + brand.ringTimeoutSeconds + '" answerOnBridge="true" action="' +
        xml(endpoint("/webhooks/twilio/voice/result?call=" + id)) + '" method="POST"><Number' +
        numberAttrs + ">" + xml(settings.ownerPhone) + "</Number></Dial>");
    }
    if (call.status === "missed") {
      const texted = list("messages").some((m) => m.callId === call.id && m.kind === "textback" &&
        ["queued", "sending", "sent", "simulated"].includes(m.status));
      const m = list("messages").find((x) => x.callId === call.id && x.kind === "textback");
      let spoken = "Sorry, we are unable to take your call.";
      if (call.reason === "after-hours") spoken = "Thank you for calling " + brand.company.name + ". We are currently closed.";
      if (texted) {
        spoken += m.status === "queued" && shouldDefer(m)
          ? " We will send you a text message when our messaging hours resume."
          : " We are sending you a text message so you can tell us how we can help.";
      } else {
        spoken += " Please try again during business hours.";
      }
      return twiml(say(spoken) + "<Hangup/>");
    }
    return twiml("<Hangup/>");
  }

  function incomingCall(p) {
    const id = field(p.CallSid, "CallSid", 100, true);
    const existing = storage.get("calls", id);
    if (existing) return callResponse(existing);
    const phone = normalizePhone(p.From);
    const c = condition();
    const t = threadFor(phone);
    let call = save("calls", {
      id, phone: phone || "", threadId: t?.id || null,
      status: c.open ? "ringing" : "missed",
      reason: c.open ? "" : "after-hours",
      screened: c.open && brand.screenCalls,
      answered: false, createdAt: iso(), endedAt: c.open ? null : iso(),
      recoveredAt: null, fallbackAt: null, note: "",
    });
    if (!c.open) call = processMissed(call);
    kick();
    return callResponse(call);
  }

  function processMissed(call) {
    let m = null;
    if (call.phone) {
      const cutoff = now().getTime() - brand.textBackCooldownMinutes * 60000;
      const recent = list("messages").find((x) => x.kind === "textback" && x.to === call.phone &&
        (x.status === "queued" || x.status === "sending" ||
          (ACCEPTED.has(x.status) && new Date(x.sentAt || x.createdAt).getTime() > cutoff)));
      if (recent) {
        call.note = "Text-back skipped because this caller was contacted recently.";
      } else {
        const t = threadFor(call.phone);
        m = enqueue({
          channel: "sms", to: call.phone, kind: "textback", callId: call.id, threadId: t.id,
          body: render(call.reason === "after-hours" ? brand.messages.afterHours : brand.messages.missedCall),
        });
        call.textBackId = m.id;
      }
    } else call.note = "Caller number is unavailable; no text sent.";
    save("calls", call);
    const t = call.phone ? threadFor(call.phone) : null;
    notify("Missed call (" + call.reason + ") from " + (t?.name ? t.name + " " : "") +
      (call.phone || "unknown caller") + "." +
      (m ? " Text-back: " + (m.status === "queued" ? (shouldDefer(m) ? "deferred until quiet hours end." : "queued.") : m.status + ".") :
        " " + call.note), "Missed call");
    return call;
  }

  function finishCall(call, outcome) {
    if (!call) throw new HttpError(404, "Unknown call.");
    if (call.status !== "ringing") return call;
    const answered = outcome === "completed" || outcome === "answered";
    if (!answered && !MISSED.has(outcome)) throw new HttpError(400, "Unknown call outcome.");
    call.endedAt = iso();
    call.fallbackAt = null;
    if ((answered && (!call.screened || call.accepted)) || (call.screened && call.accepted)) {
      call.status = "answered";
      call.reason = "";
      save("calls", call);
    } else {
      call.status = "missed";
      call.reason = answered ? "no-answer" : outcome;
      call = processMissed(call);
    }
    kick();
    return call;
  }

  function lookupCall(p, queryId) {
    const id = queryId || p.ParentCallSid || p.CallSid;
    return need("calls", String(id || ""));
  }

  function dialResult(p, queryId) {
    const call = lookupCall(p, queryId);
    let outcome = String(p.DialCallStatus || "");
    if (outcome === "completed" && p.DialBridged === "false") outcome = "no-answer";
    if (!outcome) throw new HttpError(400, "DialCallStatus is required.");
    return callResponse(finishCall(call, outcome));
  }

  function legStatus(p, queryId) {
    let call = lookupCall(p, queryId);
    const status = String(p.CallStatus || "");
    if (call.status !== "ringing") return twiml();
    if (status === "in-progress") {
      if (!call.screened) save("calls", { ...call, answered: true });
    } else if (status === "completed" || MISSED.has(status)) {
      call = finishCall(call, status);
    }
    return twiml();
  }

  function parentStatus(p) {
    const call = storage.get("calls", String(p.CallSid || ""));
    if (!call || call.status !== "ringing") return twiml();
    if (["completed", "canceled", "busy", "failed", "no-answer"].includes(p.CallStatus)) {
      // Allow the more specific child-leg callback to arrive first.
      save("calls", { ...call, fallbackAt: new Date(now().getTime() + 8000).toISOString() });
    }
    return twiml();
  }

  function screen(queryId) {
    const call = need("calls", String(queryId || ""));
    if (call.status !== "ringing") return twiml("<Hangup/>");
    return twiml('<Gather numDigits="1" timeout="6" method="POST" action="' +
      xml(endpoint("/webhooks/twilio/voice/accept?call=" + encodeURIComponent(call.id))) + '">' +
      say("Call for " + brand.company.name + ". Press 1 to accept this call.") +
      "</Gather><Hangup/>");
  }

  function accept(p, queryId) {
    const call = need("calls", String(queryId || ""));
    if (p.Digits === "1" && call.status === "ringing") {
      save("calls", { ...call, accepted: true, answered: true });
      return twiml();
    }
    return twiml("<Hangup/>");
  }

  function incomingSms(p) {
    const sid = field(p.MessageSid || p.SmsSid, "MessageSid", 100, true);
    if (list("messages").some((m) => m.direction === "in" && m.externalId === sid)) return twiml();
    const phone = normalizePhone(p.From);
    if (!phone) throw new HttpError(400, "Invalid sender phone number.");
    let body = field(p.Body, "Body", 5000);
    if (Number(p.NumMedia || 0) > 0) body += (body ? "\n" : "") + "[Attachment received; view it in Twilio. Attachments are not stored here.]";
    if (!body) throw new HttpError(400, "Message body is required.");
    const thread = threadFor(phone);
    const keyword = body.toUpperCase().replace(/[.!]+$/g, "").trim();
    const twilioOpt = String(p.OptOutType || "").toUpperCase();
    let type = "inbound";
    if (STOP.has(keyword) || twilioOpt === "STOP") type = "stop";
    else if (START.has(keyword) || twilioOpt === "START" || (keyword === "YES" && optedOut("sms", phone))) type = "start";
    else if (HELP.has(keyword) || twilioOpt === "HELP") type = "help";

    save("messages", {
      id: randomUUID(), audience: "customer", channel: "sms", direction: "in", kind: type,
      to: "", from: phone, body, subject: "", threadId: thread.id, status: "received",
      createdAt: iso(), sentAt: iso(), externalId: sid,
    });
    save("threads", { ...need("threads", thread.id), unread: thread.unread + 1, updatedAt: iso() });

    if (type === "stop") suppress("sms", phone, true, "Customer replied STOP");
    if (type === "start") suppress("sms", phone, false, "Customer replied START");

    if (type === "inbound") {
      const cutoff = now().getTime() - 7 * 86400000;
      const pending = list("calls").filter((c) => c.phone === phone && c.status === "missed" &&
        !c.recoveredAt && !c.closedAt && new Date(c.createdAt).getTime() >= cutoff);
      if (pending.length) {
        const [latest, ...older] = pending;
        save("calls", { ...latest, recoveredAt: iso(), recoveredBy: "sms" });
        for (const c of older) save("calls", { ...c, closedAt: iso(), note: "Grouped with a later missed call from this customer." });
      }
    }
    // A customer responding to a review by text should not receive an automated reminder.
    for (const j of list("jobs")) {
      if (j.phone === phone && j.status === "completed") {
        const initial = list("messages").some((m) => m.jobId === j.id && m.kind === "review" &&
          m.channel === "sms" && ACCEPTED.has(m.status));
        if (initial && !j.smsRepliedAt) {
          save("jobs", { ...j, smsRepliedAt: iso() });
          for (const m of list("messages")) {
            if (m.jobId === j.id && m.kind === "reminder" && m.channel === "sms" && m.status === "queued") {
              save("messages", { ...m, status: "canceled", error: "Customer replied." });
            }
          }
        }
      }
    }

    const prefix = type === "stop" ? "Customer opted out" : type === "start" ? "Customer opted back in" : "New text";
    notify(prefix + " from " + (thread.name ? thread.name + " " : "") + phone + ": " + body.slice(0, 500), prefix);
    kick();
    // Live Twilio sends its own STOP, START, and HELP confirmations.
    return twiml();
  }

  function reply(threadId, body) {
    object(body);
    const t = need("threads", threadId);
    const text = field(body.body, "Message", 1600, true);
    if (optedOut("sms", t.phone)) throw new HttpError(409, "This customer opted out of SMS.");
    if (providers.sms.disabled) throw new HttpError(409, "SMS is disabled.");
    if (!settings.smsPrefixes.some((p) => t.phone.startsWith(p))) throw new HttpError(400, "Phone number is outside SMS_ALLOWED_PREFIXES.");
    const m = enqueue({ channel: "sms", to: t.phone, body: text, kind: "manual", threadId: t.id });
    save("threads", { ...need("threads", t.id), unread: 0 });
    kick();
    return m;
  }

  function normalizeJob(input, { completed = true } = {}) {
    object(input);
    const name = field(input.name, "name", 120, true);
    const rawPhone = field(input.phone, "phone", 30);
    const phone = rawPhone ? normalizePhone(rawPhone) : "";
    if (rawPhone && !phone) throw new HttpError(400, "Invalid phone number.");
    const email = field(input.email, "email", 254).toLowerCase();
    if (email && !validEmail(email)) throw new HttpError(400, "Invalid email address.");
    if (!phone && !email) throw new HttpError(400, "Provide a phone number or email address.");
    const externalId = field(input.id, "id", 150);
    const service = field(input.service, "service", 120) || "home service";
    let channel = field(input.channel, "channel", 10).toLowerCase();
    if (channel && !["sms", "email", "both"].includes(channel)) throw new HttpError(400, "channel must be sms, email, or both.");
    if (!channel) {
      channel = brand.reviewChannel;
      if (channel === "sms" && !phone && email) channel = "email";
      if (channel === "email" && !email && phone) channel = "sms";
      if (channel === "both" && !phone) channel = "email";
      if (channel === "both" && !email) channel = "sms";
    }
    if (["sms", "both"].includes(channel) && !phone) throw new HttpError(400, "SMS review requests require a phone number.");
    if (["email", "both"].includes(channel) && !email) throw new HttpError(400, "Email review requests require an email address.");
    const smsConsent = consent(input.sms_consent, "sms_consent");
    const emailConsent = consent(input.email_consent, "email_consent");
    return { externalId, name, phone, email, service, channel, smsConsent, emailConsent, completed };
  }

  function findJob(externalId) {
    return externalId ? list("jobs").find((j) => j.externalId === externalId) : null;
  }

  function createJob(input, source, completed = true) {
    object(input);
    const externalId = field(input.id, "id", 150);
    const existing = findJob(externalId);
    if (existing) {
      // An integration may complete a job that was previously created as open.
      if (completed && existing.status === "open") {
        const n = normalizeJob({
          id: existing.externalId, name: existing.name, phone: existing.phone, email: existing.email,
          service: existing.service, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== "")),
          ...(input.channel ? {} : { channel: existing.channel }),
        });
        const updated = save("jobs", {
          ...existing, name: n.name, phone: n.phone, email: n.email, service: n.service,
          channel: n.channel, smsConsent: n.smsConsent, emailConsent: n.emailConsent,
        });
        return { job: finishJob(updated), duplicate: false };
      }
      return { job: existing, duplicate: true };
    }
    const n = normalizeJob(input, { completed });
    let job = save("jobs", {
      id: randomUUID(), externalId: n.externalId, name: n.name, phone: n.phone, email: n.email,
      service: n.service, channel: n.channel, smsConsent: n.smsConsent, emailConsent: n.emailConsent,
      status: "open", source, createdAt: iso(), completedAt: null,
      token: randomBytes(18).toString("base64url"), clickedAt: null, rating: null, ratedAt: null,
      googleAt: null, feedback: "", feedbackAt: null, resolvedAt: null, reminders: {},
    });
    if (completed) job = finishJob(job);
    return { job, duplicate: false };
  }

  function reviewUrl(job) { return settings.publicUrl + "/r/" + job.token; }

  function finishJob(job) {
    job = { ...job, status: "completed", completedAt: iso() };
    save("jobs", job);
    const t = job.phone ? threadFor(job.phone, job.name, job.email) : null;
    const channels = job.channel === "both" ? ["sms", "email"] : [job.channel];
    for (const channel of channels) {
      const allowed = channel === "sms" ? job.smsConsent : job.emailConsent;
      const m = enqueue({
        channel, to: channel === "sms" ? job.phone : job.email,
        kind: "review", jobId: job.id,
        threadId: channel === "sms" ? t?.id || null : null,
        ...reviewContent(job, channel, false),
      });
      if (!allowed) {
        save("messages", { ...m, status: "skipped", error: "Consent was not recorded for this channel." });
      }
    }
    kick();
    return job;
  }

  function reviewContent(job, channel, reminder) {
    const values = { name: job.name, service: job.service, reviewUrl: reviewUrl(job) };
    if (channel === "sms") {
      return { body: render(reminder ? brand.messages.reviewReminder : brand.messages.review, values) };
    }
    const unsubscribeUrl = settings.publicUrl + "/unsubscribe/" + job.token;
    return {
      subject: render(reminder ? brand.messages.reminderEmailSubject : brand.messages.reviewEmailSubject, values)
        .replace(/[\r\n]+/g, " "),
      body: render(reminder ? brand.messages.reminderEmail : brand.messages.reviewEmail, values) +
        "\n\nTo stop review emails, visit: " + unsubscribeUrl,
      unsubscribeUrl,
    };
  }

  function completeJob(id, input) {
    object(input);
    const job = need("jobs", id);
    if (job.status === "completed") return { job, duplicate: true };
    const n = normalizeJob({
      name: job.name, phone: job.phone, email: job.email, service: job.service,
      channel: input.channel || job.channel,
      sms_consent: input.sms_consent ?? job.smsConsent,
      email_consent: input.email_consent ?? job.emailConsent,
    });
    return {
      job: finishJob(save("jobs", { ...job, channel: n.channel, smsConsent: n.smsConsent, emailConsent: n.emailConsent })),
      duplicate: false,
    };
  }

  function importCsv(csv, preview = true) {
    const parsed = parseCsv(csv);
    const errors = [], rows = [], seen = new Set();
    for (const r of parsed) {
      try {
        if (r.error) throw new HttpError(400, r.error);
        if (!String(r.data.id || "").trim()) throw new HttpError(400, "id is required.");
        const n = normalizeJob(r.data);
        const duplicate = Boolean(findJob(n.externalId) || seen.has(n.externalId));
        seen.add(n.externalId);
        rows.push({ row: r.row, duplicate, ...n, input: r.data });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        errors.push({ row: r.row, error: e.message });
      }
    }
    if (!preview && errors.length) throw new HttpError(400, "Fix the CSV errors before importing. No jobs were imported.", { errors });
    let imported = 0, duplicates = 0;
    if (!preview) {
      for (const r of rows) {
        if (r.duplicate) { duplicates++; continue; }
        const result = createJob(r.input, "csv", true);
        if (result.duplicate) duplicates++; else imported++;
      }
      kick();
    }
    return {
      preview, imported, duplicates: preview ? rows.filter((r) => r.duplicate).length : duplicates,
      errors,
      rows: rows.map(({ input, ...r }) => r),
    };
  }

  function jobByToken(token) {
    const job = list("jobs").find((j) => j.token === token && j.status === "completed");
    if (!job) throw new HttpError(404, "This review link is not valid.");
    if (now().getTime() - new Date(job.completedAt).getTime() > brand.reviewLinkExpiryDays * 86400000) {
      throw new HttpError(410, "This review link has expired.");
    }
    return job;
  }

  function cancelReviewMessages(jobId, reason) {
    for (const m of list("messages")) {
      if (m.jobId === jobId && m.kind === "reminder" && ["queued", "failed"].includes(m.status)) {
        save("messages", { ...m, status: "canceled", error: reason });
      }
    }
  }

  function openReview(token, track = true) {
    let job = jobByToken(token);
    if (track && !job.clickedAt) job = save("jobs", { ...job, clickedAt: iso() });
    return job;
  }

  function rate(token, value) {
    let job = jobByToken(token);
    if (!/^[1-5]$/.test(String(value))) throw new HttpError(400, "Choose a rating from 1 to 5.");
    if (job.rating) throw new HttpError(409, "A rating has already been submitted for this job.");
    const rating = Number(value);
    job = save("jobs", {
      ...job, clickedAt: job.clickedAt || iso(), rating, ratedAt: iso(),
      googleAt: rating >= 4 ? iso() : null,
    });
    for (const m of list("messages")) {
      if (m.jobId === job.id && ["review", "reminder"].includes(m.kind) && ["queued", "failed"].includes(m.status)) {
        save("messages", { ...m, status: "canceled", error: "Customer already rated the job." });
      }
    }
    if (rating <= 3) {
      notify("Low rating: " + job.name + " rated " + job.service + " " + rating +
        "/5. Contact: " + [job.phone, job.email].filter(Boolean).join(", "), "Customer feedback");
      kick();
    }
    return job;
  }

  function feedback(token, value) {
    const job = jobByToken(token);
    if (!job.rating || job.rating > 3) throw new HttpError(400, "Choose a rating before sending private feedback.");
    if (job.feedbackAt) throw new HttpError(409, "Feedback has already been submitted.");
    const text = field(value, "Feedback", 2000, true);
    const saved = save("jobs", { ...job, feedback: text, feedbackAt: iso() });
    notify("Private feedback from " + job.name + " (" + job.rating + "/5): " + text.slice(0, 1000), "Private customer feedback");
    kick();
    return saved;
  }

  function googleClick(token) {
    const job = jobByToken(token);
    if (!job.googleAt) save("jobs", { ...job, googleAt: iso() });
    return job;
  }

  function unsubscribe(token) {
    // Unsubscribe links remain valid after the rating link expires.
    const job = list("jobs").find((j) => j.token === token && j.status === "completed");
    if (!job || !job.email) throw new HttpError(404, "This unsubscribe link is not valid.");
    suppress("email", job.email, true, "Customer unsubscribed by email");
    return job;
  }

  function reminderSkipped(job, initial) {
    return Boolean(job.rating || (initial.channel === "sms" && job.smsRepliedAt));
  }

  function scheduleReminders() {
    const days = prefs().reviewReminderDays;
    const messages = list("messages");
    if (!days) {
      for (const m of messages) {
        if (m.kind === "reminder" && m.status === "queued") {
          save("messages", { ...m, status: "canceled", error: "Review reminders are disabled." });
        }
      }
      return;
    }
    const byJob = new Map();
    for (const m of messages) {
      if (m.jobId) {
        if (!byJob.has(m.jobId)) byJob.set(m.jobId, []);
        byJob.get(m.jobId).push(m);
      }
    }
    for (const original of list("jobs")) {
      if (original.status !== "completed") continue;
      let job = original;
      for (const initial of (byJob.get(job.id) || []).filter((m) => m.kind === "review" && ACCEPTED.has(m.status))) {
        const channel = initial.channel;
        if (job.reminders?.[channel]) continue;
        const due = new Date(initial.sentAt).getTime() + days * 86400000;
        if (due > now().getTime()) continue;
        job = save("jobs", { ...job, reminders: { ...job.reminders, [channel]: true } });
        if (reminderSkipped(job, initial)) continue;
        if (now().getTime() - new Date(job.completedAt).getTime() > brand.reviewLinkExpiryDays * 86400000) continue;
        enqueue({
          channel, to: initial.to, kind: "reminder", jobId: job.id, threadId: initial.threadId,
          ...reviewContent(job, channel, true),
        });
      }
    }
  }

  async function tick() {
    if (closed) return;
    for (const c of list("calls")) {
      if (c.status === "ringing" && c.fallbackAt && new Date(c.fallbackAt) <= now()) {
        finishCall(c, (c.screened ? c.accepted : c.answered) ? "completed" : "canceled");
      }
    }
    scheduleReminders();
    const today = localParts(now(), brand.timezone).date;
    let sentToday = list("messages").filter((m) => m.audience === "customer" && m.direction === "out" &&
      m.sentAt && ["sent", "simulated", "failed"].includes(m.status) &&
      localParts(new Date(m.sentAt), brand.timezone).date === today).length;

    const due = list("messages").filter((m) => m.direction === "out" && m.status === "queued").reverse();
    for (const candidate of due) {
      if (closed) break;
      let m = storage.get("messages", candidate.id);
      if (!m || m.status !== "queued") continue;

      if (m.audience === "customer") {
        if (optedOut(m.channel, m.to)) {
          save("messages", { ...m, status: "canceled", error: "Customer opted out." });
          continue;
        }
        const job = m.jobId ? storage.get("jobs", m.jobId) : null;
        if (job && ["review", "reminder"].includes(m.kind)) {
          if (job.rating || (m.kind === "reminder" && m.channel === "sms" && job.smsRepliedAt)) {
            save("messages", { ...m, status: "canceled", error: "Customer already responded." });
            continue;
          }
          if (now().getTime() - new Date(job.completedAt).getTime() > brand.reviewLinkExpiryDays * 86400000) {
            save("messages", { ...m, status: "canceled", error: "Review link expired." });
            continue;
          }
        }
        if (m.kind === "reminder") {
          const days = prefs().reviewReminderDays;
          const initial = list("messages").find((x) => x.jobId === m.jobId && x.kind === "review" && x.channel === m.channel);
          if (!days) {
            save("messages", { ...m, status: "canceled", error: "Review reminders are disabled." });
            continue;
          }
          if (initial?.sentAt && now().getTime() < new Date(initial.sentAt).getTime() + days * 86400000) continue;
        }
        if (shouldDefer(m)) {
          if (scenario() === "auto" || !m.deferred) {
            const scheduledAt = scenario() === "auto" && m.deferred && new Date(m.scheduledAt) > now()
              ? m.scheduledAt : nextAllowed();
            if (!m.deferred || m.scheduledAt !== scheduledAt) save("messages", { ...m, deferred: true, scheduledAt });
          }
          continue;
        }
        if (sentToday >= settings.dailyLimit) {
          save("messages", { ...m, status: "failed", error: "Daily customer message limit reached." });
          continue;
        }
      }

      m = save("messages", { ...m, status: "sending", attempts: m.attempts + 1, error: "" });
      try {
        const result = await providers[m.channel].send({
          ...m, idempotencyKey: m.id,
          replyTo: m.audience === "customer" && m.channel === "email" ? brand.company.email : undefined,
        });
        m = save("messages", {
          ...m, status: providers[m.channel].name === "console" ? "simulated" : "sent",
          sentAt: iso(), externalId: result?.id || "", deferred: false,
        });
      } catch (e) {
        const error = String(e?.message || "Provider error").slice(0, 300);
        m = save("messages", { ...m, status: "failed", error, sentAt: null, deferred: false });
        if (m.audience === "customer" && m.channel === "sms" && /\(21610\)/.test(error)) {
          suppress("sms", m.to, true, "Twilio reported that the recipient opted out");
        }
      }
      if (m.audience === "customer" && ACCEPTED.has(m.status)) sentToday++;
    }
  }

  function kick() {
    if (closed) return Promise.resolve();
    dirty = true;
    if (!worker) {
      worker = (async () => {
        await Promise.resolve();
        try {
          do {
            dirty = false;
            await tick();
          } while (dirty && !closed);
        } catch (e) {
          logger.error("Message processing failed:", e?.message || e);
        } finally {
          worker = null;
        }
      })();
    }
    return worker;
  }

  async function idle() {
    while (worker) await worker;
  }

  function recover() {
    for (const m of list("messages")) {
      if (m.status === "sending") {
        save("messages", { ...m, status: "failed", error: "Sending was interrupted. Check the provider before retrying." });
      }
    }
  }

  function retry(id) {
    const m = need("messages", id);
    if (m.status !== "failed") throw new HttpError(409, "Only failed messages can be retried.");
    if (m.audience === "customer" && optedOut(m.channel, m.to)) throw new HttpError(409, "This customer opted out.");
    save("messages", { ...m, status: "queued", error: "", scheduledAt: iso() });
    kick();
  }

  function updatePreferences(input) {
    object(input);
    const current = prefs();
    let values;
    if (input.reset === true) values = {};
    else {
      const allowed = ["averageJobValue", "estimatedConversionPercent", "reviewReminderDays", "quietEnabled", "quietStart", "quietEnd"];
      for (const k of Object.keys(input)) if (!allowed.includes(k)) throw new HttpError(400, "Unknown setting: " + k);
      values = { ...current };
      if ("averageJobValue" in input) values.averageJobValue = numeric(input.averageJobValue, "Average job value", 0, 1000000, false);
      if ("estimatedConversionPercent" in input) values.estimatedConversionPercent =
        numeric(input.estimatedConversionPercent, "Estimated conversion", 0, 100, false);
      if ("reviewReminderDays" in input) values.reviewReminderDays = numeric(input.reviewReminderDays, "Reminder days", 0, 60);
      if ("quietEnabled" in input) {
        if (typeof input.quietEnabled !== "boolean") throw new HttpError(400, "quietEnabled must be true or false.");
        values.quietEnabled = input.quietEnabled;
      }
      for (const k of ["quietStart", "quietEnd"]) {
        if (k in input) {
          if (!validTime(input[k])) throw new HttpError(400, "Quiet hours must use HH:MM.");
          values[k] = input[k];
        }
      }
      if (values.quietEnabled && values.quietStart === values.quietEnd) {
        throw new HttpError(400, "Quiet hours start and end must be different.");
      }
    }
    save("meta", { id: "preferences", values });
    for (const m of list("messages")) {
      if (m.status === "queued") save("messages", { ...m, deferred: false, scheduledAt: iso() });
    }
    kick();
    return prefs();
  }

  function setScenario(value) {
    if (settings.live) throw new HttpError(403, "The simulator is disabled in live mode.");
    if (!["auto", "open", "after-hours", "quiet"].includes(value)) throw new HttpError(400, "Unknown time scenario.");
    save("meta", { id: "demo", scenario: value });
    kick();
  }

  function simulate(input) {
    if (settings.live) throw new HttpError(403, "The simulator is disabled in live mode.");
    object(input);
    if (input.scenario) setScenario(input.scenario);
    const action = input.action;
    if (action === "scenario") return { ok: true };
    if (action === "call") {
      const phone = field(input.phone, "phone", 30, true);
      if (!normalizePhone(phone)) throw new HttpError(400, "Enter a valid phone number.");
      const outcome = input.outcome || "no-answer";
      if (!["completed", ...MISSED].includes(outcome)) throw new HttpError(400, "Unknown call outcome.");
      const id = "CA" + randomUUID().replaceAll("-", "");
      const initial = incomingCall({ CallSid: id, From: phone });
      let call = need("calls", id);
      let final = initial;
      if (call.status === "ringing") {
        if (call.screened && outcome === "completed") save("calls", { ...call, accepted: true, answered: true });
        final = dialResult({ CallSid: id, DialCallStatus: outcome }, id);
      }
      call = need("calls", id);
      return { ok: true, call, initial, final };
    }
    if (action === "sms") {
      incomingSms({ From: input.phone, Body: input.body, MessageSid: "SM" + randomUUID().replaceAll("-", "") });
      return { ok: true };
    }
    if (action === "reminders") {
      const days = prefs().reviewReminderDays;
      if (!days) throw new HttpError(400, "Review reminders are disabled.");
      // Move unrated demo review requests backward so the normal reminder worker becomes due.
      let advanced = 0;
      for (const job of list("jobs")) {
        if (job.status !== "completed" || job.rating) continue;
        let changed = false;
        for (const m of list("messages")) {
          if (m.jobId === job.id && m.kind === "review" && ACCEPTED.has(m.status) && !job.reminders?.[m.channel]) {
            const past = new Date(now().getTime() - days * 86400000 - 1000).toISOString();
            save("messages", { ...m, sentAt: past });
            changed = true;
          }
        }
        if (changed) advanced++;
      }
      kick();
      return { ok: true, advanced };
    }
    throw new HttpError(400, "Unknown simulator action.");
  }

  function stats(period = "month") {
    const month = localParts(now(), brand.timezone).month;
    const inside = (v) => Boolean(v && (period === "all" || localParts(new Date(v), brand.timezone).month === month));
    const calls = list("calls").filter((c) => inside(c.createdAt));
    const missed = calls.filter((c) => c.status === "missed");
    const recovered = list("calls").filter((c) => c.recoveredAt && inside(c.recoveredAt));
    const messages = list("messages");
    const sentReviews = messages.filter((m) => m.kind === "review" && ACCEPTED.has(m.status));
    const requestedIds = new Set(sentReviews.filter((m) => inside(m.sentAt)).map((m) => m.jobId));
    const jobs = list("jobs");
    const cohort = jobs.filter((j) => requestedIds.has(j.id));
    const rated = cohort.filter((j) => j.rating);
    const p = prefs();
    return {
      period,
      calls: calls.length,
      answered: calls.filter((c) => c.status === "answered").length,
      missed: missed.length,
      recovered: recovered.length,
      estimatedRevenue: Math.round(recovered.length * p.averageJobValue * p.estimatedConversionPercent / 100),
      reviewsSent: cohort.length,
      reviewMessagesSent: sentReviews.filter((m) => inside(m.sentAt)).length,
      remindersSent: messages.filter((m) => m.kind === "reminder" && ACCEPTED.has(m.status) && inside(m.sentAt)).length,
      clicked: cohort.filter((j) => j.clickedAt).length,
      rated: rated.length,
      google: cohort.filter((j) => j.googleAt).length,
      averageRating: rated.length ? Math.round(rated.reduce((a, j) => a + j.rating, 0) / rated.length * 10) / 10 : null,
      distribution: [1, 2, 3, 4, 5].map((n) => rated.filter((j) => j.rating === n).length),
      queued: messages.filter((m) => m.status === "queued").length,
      failed: messages.filter((m) => m.status === "failed").length,
      optedOut: list("suppressions").filter((s) => s.optedOut).length,
    };
  }

  function snapshot(period = "month") {
    const messages = list("messages");
    const threads = list("threads").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      stats: stats(period),
      calls: list("calls").slice(0, 500),
      threads: threads.map((t) => {
        const ms = messages.filter((m) => m.threadId === t.id && m.audience === "customer");
        return { ...t, optedOut: optedOut("sms", t.phone), lastMessage: ms[0] || null };
      }),
      messages: messages.slice(0, 3000).map(({ unsubscribeUrl, ...m }) => m),
      jobs: list("jobs").slice(0, 1000).map((j) => ({
        ...j, reviewUrl: j.status === "completed" ? reviewUrl(j) : null,
      })),
      suppressions: list("suppressions").filter((s) => s.optedOut),
      preferences: prefs(),
      config: {
        mode: settings.mode, timezone: brand.timezone, currency: brand.currency,
        ringTimeoutSeconds: brand.ringTimeoutSeconds, reviewChannel: brand.reviewChannel,
        sms: providers.sms.name, email: providers.email.name, storage: settings.storage,
        company: brand.company.name, condition: condition(),
      },
    };
  }

  return {
    incomingCall, dialResult, legStatus, parentStatus, screen, accept, incomingSms,
    reply, createJob, completeJob, importCsv, openReview, rate, feedback, googleClick,
    unsubscribe, suppress, retry, updatePreferences, simulate, snapshot, stats,
    kick, idle, recover, prefs, need,
    markRead(id) { save("threads", { ...need("threads", id), unread: 0 }); },
    markRecovered(id) {
      const c = need("calls", id);
      if (c.status !== "missed") throw new HttpError(400, "Only missed calls can be marked recovered.");
      if (!c.recoveredAt) save("calls", { ...c, recoveredAt: iso(), recoveredBy: "owner" });
    },
    resolveFeedback(id) {
      const j = need("jobs", id);
      if (!j.rating || j.rating > 3) throw new HttpError(400, "This job has no low rating.");
      save("jobs", { ...j, resolvedAt: iso() });
    },
    jobUnsubscribed(token) {
      const j = list("jobs").find((x) => x.token === token && x.status === "completed");
      if (!j || !j.email) throw new HttpError(404, "This unsubscribe link is not valid.");
      return j;
    },
    async close() { closed = true; await idle(); },
  };
}
