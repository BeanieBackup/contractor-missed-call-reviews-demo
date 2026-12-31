import { createHash } from "node:crypto";

function uuid(key) {
  const h = createHash("sha256").update("summit-reviews-" + key).digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}

export function seedDemo(storage, settings, clock = new Date()) {
  if (settings.live) throw new Error("Seeding is disabled in live mode.");
  if (["calls", "jobs", "threads", "messages"].some((k) => storage.list(k).length)) return 0;

  const b = settings.brand;
  // Keep most sample records in the current month, while retaining a previous-month record.
  const monthParts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: b.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(clock).map(p => [p.type, p.value]));
  const minutesIntoMonth = (Number(monthParts.day) - 1) * 1440 +
    Number(monthParts.hour) * 60 + Number(monthParts.minute);
  const scale = Math.min(1, Math.max(0.001, (minutesIntoMonth - 1) / (5 * 1440)));
  const at = (hoursAgo) => new Date(clock.getTime() - hoursAgo * 3600000 * scale).toISOString();

  const customers = [
    ["Maya Chen", "Air conditioning repair"],
    ["Daniel Brooks", "Water heater replacement"],
    ["Priya Shah", "Drain cleaning"],
    ["Marcus Ellis", "Furnace tune-up"],
    ["Sofia Alvarez", "Electrical outlet repair"],
    ["Ethan Walker", "Roof leak inspection"],
    ["Grace Miller", "Heat pump maintenance"],
    ["Owen Carter", "Bathroom leak"],
    ["Hannah Reed", "Thermostat installation"],
    ["Liam Foster", "Sewer line inspection"],
    ["Olivia Grant", "Panel inspection"],
    ["Noah Bennett", "Gutter repair"],
  ];
  let sequence = 0;
  const phone = (i) => "+1555555" + String(110 + i).padStart(4, "0");
  const email = (i) => customers[i][0].toLowerCase().replace(/[^a-z]+/g, ".") + "@example.com";

  function thread(i, updated) {
    const id = uuid("thread-" + i);
    const old = storage.get("threads", id);
    const t = {
      id, phone: phone(i), name: customers[i][0], email: email(i),
      unread: old?.unread || 0, createdAt: old?.createdAt || updated,
      updatedAt: old && old.updatedAt > updated ? old.updatedAt : updated,
    };
    storage.put("threads", t);
    return id;
  }
  function message(i, direction, body, time, kind, extra = {}) {
    const n = sequence++;
    const channel = extra.channel || "sms";
    const audience = extra.audience || "customer";
    const m = {
      id: uuid("message-" + n), audience, channel, direction, kind,
      to: direction === "in" ? "" : channel === "email" ? email(i) : phone(i),
      ...(direction === "in" ? { from: phone(i) } : {}),
      body, subject: "", threadId: audience === "customer" && channel === "sms" ? thread(i, time) : null,
      jobId: null, callId: null, status: direction === "in" ? "received" : "simulated",
      error: "", createdAt: time, scheduledAt: time, sentAt: time,
      externalId: "demo-seed-" + n, attempts: direction === "in" ? 0 : 1,
      ...extra,
    };
    storage.put("messages", m);
    return m;
  }

  const calls = [
    { i: 0, status: "missed", reason: "no-answer", reply: "Hi, my AC stopped blowing cold air. Can someone come by today?", owner: "Absolutely. We have a technician available this afternoon. Does 3 PM work?", recover: true },
    { i: 1, status: "missed", reason: "busy", reply: "Our water heater is leaking in the garage.", owner: "I'm sorry about that. Please shut off the water supply to the heater if it's safe. I can send a plumber over.", recover: true },
    { i: 2, status: "missed", reason: "after-hours", reply: "Could I book a drain cleaning for tomorrow morning?", recover: true },
    { i: 3, status: "answered", reason: "" },
    { i: 4, status: "missed", reason: "no-answer", reply: "Two outlets in my kitchen stopped working.", recover: true },
    { i: 5, status: "missed", reason: "canceled" },
    { i: 6, status: "answered", reason: "" },
    { i: 7, status: "missed", reason: "after-hours", reply: "STOP" },
  ];
  calls.forEach((c, index) => {
    const base = 2 + index * 5;
    const time = at(base);
    const id = "seed-call-" + (index + 1);
    const threadId = thread(c.i, time);
    const call = {
      id, phone: phone(c.i), threadId, status: c.status, reason: c.reason,
      screened: false, answered: c.status === "answered", createdAt: time,
      endedAt: at(base - 0.01), recoveredAt: c.recover ? at(base - 0.1) : null,
      ...(c.recover ? { recoveredBy: "sms" } : {}),
      fallbackAt: null, note: "",
    };
    if (c.status === "missed") {
      const text = b.company.name + ": Sorry we missed you, " +
        (c.reason === "after-hours" ? "we are closed right now. What" : "what") +
        " can we help with? Reply here or book: " + b.company.bookingUrl + " Reply STOP to opt out.";
      call.textBackId = message(c.i, "out", text, at(base - 0.02), "textback", { callId: id }).id;
      message(c.i, "out", "Missed call (" + c.reason + ") from " + customers[c.i][0] + " " + phone(c.i) + ".",
        at(base - 0.02), "notification", { audience: "owner", channel: "email", to: b.owner.email,
          subject: b.company.name + " — Missed call" });
    }
    if (c.reply) message(c.i, "in", c.reply, at(base - 0.1), c.reply === "STOP" ? "stop" : "inbound");
    if (c.owner) message(c.i, "out", c.owner, at(base - 0.2), "manual");
    storage.put("calls", call);
    if (c.reply && (c.i === 2 || c.i === 4)) {
      const t = storage.get("threads", threadId);
      storage.put("threads", { ...t, unread: 1 });
    }
  });

  storage.put("suppressions", {
    id: "sms:" + phone(7), channel: "sms", value: phone(7), optedOut: true,
    reason: "Customer replied STOP", createdAt: at(34.9), updatedAt: at(34.9),
  });

  const reviews = [
    { i: 0, rating: 5, hours: 96 },
    { i: 1, rating: 5, hours: 90 },
    { i: 2, rating: 4, hours: 80 },
    { i: 3, rating: 2, hours: 72, feedback: "The technician did good work, but arrived over an hour late and nobody called to let me know." },
    { i: 4, rating: null, hours: 40, clicked: true },
    { i: 5, rating: null, hours: 30 },
    { i: 6, rating: 5, hours: 20, channel: "email" },
    { i: 8, rating: null, hours: 8, channel: "both" },
    { i: 9, rating: 4, hours: 6, channel: "email" },
    { i: 10, open: true, hours: 3 },
    { i: 11, open: true, hours: 1 },
  ];
  reviews.forEach((r, index) => {
    const time = at(r.hours);
    const id = uuid("job-" + index);
    const token = createHash("sha256").update("summit-demo-review-" + index).digest("base64url").slice(0, 24);
    const channel = r.channel || "sms";
    const job = {
      id, externalId: "DEMO-" + (1001 + index), name: customers[r.i][0],
      phone: phone(r.i), email: email(r.i), service: customers[r.i][1], channel,
      smsConsent: true, emailConsent: channel !== "sms",
      status: r.open ? "open" : "completed", source: ["dashboard", "webhook", "csv"][index % 3],
      createdAt: time, completedAt: r.open ? null : time, token,
      clickedAt: r.rating || r.clicked ? at(r.hours - 0.5) : null,
      rating: r.rating || null, ratedAt: r.rating ? at(r.hours - 0.6) : null,
      googleAt: r.rating >= 4 ? at(r.hours - 0.6) : null,
      feedback: r.feedback || "", feedbackAt: r.feedback ? at(r.hours - 0.7) : null,
      resolvedAt: null, reminders: {},
    };
    storage.put("jobs", job);
    if (r.open) return;
    const link = settings.publicUrl + "/r/" + token;
    for (const ch of channel === "both" ? ["sms", "email"] : [channel]) {
      const extra = ch === "email" ? {
        channel: "email", subject: "How did we do? — " + b.company.name,
        unsubscribeUrl: settings.publicUrl + "/unsubscribe/" + token,
      } : {};
      const body = ch === "email"
        ? "Hi " + job.name.split(" ")[0] + ",\n\nThank you for choosing " + b.company.name +
          " for " + job.service + ".\n\n" + link + "\n\nTo stop review emails, visit: " + extra.unsubscribeUrl
        : b.company.name + ": Hi " + job.name.split(" ")[0] + ", thanks for choosing us for " + job.service +
          ". How did we do? " + link + " Reply STOP to opt out.";
      message(r.i, "out", body, time, "review", { jobId: id, ...extra });
    }
  });
  return calls.length + reviews.length;
}
