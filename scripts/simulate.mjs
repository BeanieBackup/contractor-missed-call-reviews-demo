import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ROOT, DEMO_PASSWORD } from "../src/settings.mjs";

const file = path.join(ROOT, ".env");
if (fs.existsSync(file)) process.loadEnvFile(file);
const base = (process.env.SAMPLE_URL || "http://localhost:" + (process.env.PORT || 3001)).replace(/\/$/, "");
const args = process.argv.slice(2);
const timeIndex = args.indexOf("--time");
let scenario;
if (timeIndex >= 0) {
  scenario = args[timeIndex + 1];
  args.splice(timeIndex, 2);
}
const [command = "demo", ...rest] = args;
const phone = "+15555550180";

async function api(route, body) {
  const response = await fetch(base + route, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: "Basic " + Buffer.from((process.env.DASHBOARD_USER || "owner") + ":" +
        (process.env.DASHBOARD_PASSWORD || DEMO_PASSWORD)).toString("base64"),
      "Content-Type": "application/json",
      "X-Requested-With": "reviews-dashboard",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(response.status + ": " + JSON.stringify(data));
  return data;
}

async function job(name = "Taylor Demo", customerPhone = "+15555550181") {
  const result = await api("/api/jobs", {
    id: "sim-" + randomUUID(), name, phone: customerPhone,
    email: "taylor@example.com", service: "Air conditioning repair",
    channel: "sms", sms_consent: true, status: "completed",
  });
  const state = await api("/api/state?period=all");
  return state.jobs.find((j) => j.id === result.id);
}

async function rate(value) {
  const j = await job(value >= 4 ? "Taylor Happy" : "Jordan Unhappy",
    value >= 4 ? "+15555550182" : "+15555550183");
  await fetch(base + "/r/" + j.token);
  const response = await fetch(base + "/r/" + j.token + "/rate", {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ rating: String(value) }),
  });
  if (response.status !== 303) throw new Error("Rating failed with HTTP " + response.status);
  if (value <= 3) {
    const feedback = await fetch(base + "/r/" + j.token + "/feedback", {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ feedback: "The technician arrived late. Please call next time." }),
    });
    if (feedback.status !== 303) throw new Error("Feedback failed with HTTP " + feedback.status);
  }
  console.log("Submitted " + value + "-star rating. Next page: " + response.headers.get("location"));
}

try {
  const state = await api("/api/state");
  if (state.config.mode !== "demo") throw new Error("This simulator only works with a demo-mode server.");
  if (scenario) await api("/api/simulate", { action: "scenario", scenario });

  switch (command) {
    case "call": {
      const [number = phone, outcome = "no-answer"] = rest;
      const r = await api("/api/simulate", { action: "call", phone: number, outcome });
      console.log(JSON.stringify(r.call, null, 2));
      break;
    }
    case "sms": {
      const [number = phone, ...words] = rest;
      console.log(await api("/api/simulate", {
        action: "sms", phone: number, body: words.join(" ") || "Can you fix my leaking faucet today?",
      }));
      break;
    }
    case "job": {
      const j = await job();
      console.log("Completed job. Rating page: " + j.reviewUrl);
      break;
    }
    case "rate": {
      const n = Number(rest[0] || 5);
      if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("Rating must be 1 to 5.");
      await rate(n);
      break;
    }
    case "reminders":
      console.log(await api("/api/simulate", { action: "reminders" }));
      break;
    case "time":
      if (!rest[0]) throw new Error("Use: npm run simulate -- time auto|open|after-hours|quiet");
      console.log(await api("/api/simulate", { action: "scenario", scenario: rest[0] }));
      break;
    case "demo": {
      const number = "+1555555" + String(160 + Math.floor(Math.random() * 20)).padStart(4, "0");
      await api("/api/simulate", { action: "call", phone: number, outcome: "no-answer" });
      await api("/api/simulate", { action: "sms", phone: number, body: "My furnace stopped working. Can you help?" });
      console.log("Simulated a missed call and a customer reply from " + number);
      const j = await job();
      console.log("Completed job. Rating page: " + j.reviewUrl);
      await rate(5);
      await rate(2);
      const after = await api("/api/state");
      console.log(JSON.stringify(after.stats, null, 2));
      break;
    }
    default:
      throw new Error("Commands: demo, call, sms, job, rate, reminders, time. See README.md.");
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
