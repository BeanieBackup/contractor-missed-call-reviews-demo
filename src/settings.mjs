import path from "node:path";
import { fileURLToPath } from "node:url";
import brandDefaults from "../business.config.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEMO_PASSWORD = "demo-summit";

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const list = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);

export function normalizePhone(input) {
  const v = String(input ?? "").trim();
  if (!v || v.length > 30 || !/^[+\d\s().-]+$/.test(v) || v.slice(1).includes("+")) return null;
  const d = v.replace(/\D/g, "");
  if (!v.startsWith("+") && d.length === 10) return "+1" + d;
  if (!v.startsWith("+") && d.length === 11 && d.startsWith("1")) return "+1" + d.slice(1);
  if (v.startsWith("+1")) return d.length === 11 ? "+" + d : null;
  if (v.startsWith("+") && /^[1-9]\d{7,14}$/.test(d)) return "+" + d;
  return null;
}

export function validEmail(v) {
  if (typeof v !== "string" || v.length > 254) return false;
  if ([...v].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) return false;
  if ([...'<>,;:"()[]'].some((c) => v.includes(c)) || v.includes(String.fromCharCode(92))) return false;
  return /^[^@]+@[^@]+[.][^@.]{2,}$/.test(v);
}

export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function httpUrl(value, name, httpsOnly = false) {
  let u;
  try { u = new URL(value); } catch { throw new Error(name + " must be a valid URL."); }
  if (!(httpsOnly ? ["https:"] : ["http:", "https:"]).includes(u.protocol) || u.username || u.password) {
    throw new Error(name + " must be " + (httpsOnly ? "an HTTPS URL." : "an HTTP(S) URL."));
  }
  return u;
}

export function numeric(value, name, min, max, integer = true) {
  if (value === "" || value === null || value === undefined || typeof value === "boolean") {
    throw new HttpError(400, name + " must be a number.");
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new HttpError(400, name + " must be " + (integer ? "an integer" : "a number") +
      " between " + min + " and " + max + ".");
  }
  return n;
}

export function validTime(v) {
  return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

function bool(env, key, fallback) {
  if (env[key] === undefined || env[key] === "") return fallback;
  if (!["true", "false"].includes(env[key])) throw new Error(key + " must be true or false.");
  return env[key] === "true";
}

function choice(value, name, values) {
  if (!values.includes(value)) throw new Error(name + " must be one of: " + values.join(", ") + ".");
  return value;
}

export function loadSettings(env = process.env) {
  const mode = (env.APP_MODE || "demo").trim();
  if (!["demo", "live"].includes(mode)) throw new Error("APP_MODE must be demo or live.");
  const live = mode === "live";
  const brand = structuredClone(brandDefaults);
  if (env.OWNER_PHONE) brand.owner.phone = env.OWNER_PHONE;
  if (env.OWNER_EMAIL) brand.owner.email = env.OWNER_EMAIL;
  if (env.BOOKING_URL) brand.company.bookingUrl = env.BOOKING_URL;
  if (env.TIMEZONE) brand.timezone = env.TIMEZONE;
  try { new Intl.DateTimeFormat("en-US", { timeZone: brand.timezone }).format(); }
  catch { throw new Error("Invalid TIMEZONE."); }
  httpUrl(brand.company.bookingUrl, "BOOKING_URL", live);

  const sms = env.SMS_PROVIDER || (live ? "twilio" : "console");
  const email = env.EMAIL_PROVIDER || (live ? "resend" : "console");
  if (!live && ![sms, email].every((p) => ["console", "disabled"].includes(p))) {
    throw new Error("Demo mode only permits console or disabled providers. Set APP_MODE=live to send real messages.");
  }

  const requireEnv = (names) => {
    const missing = names.filter((n) => !env[n]);
    if (missing.length) throw new Error("Missing required environment variables: " + missing.join(", "));
  };
  const password = env.DASHBOARD_PASSWORD || (live ? "" : DEMO_PASSWORD);
  if (live && (password.length < 12 || password === DEMO_PASSWORD)) {
    throw new Error("Live mode requires DASHBOARD_PASSWORD with at least 12 characters.");
  }

  brand.averageJobValue = numeric(env.AVERAGE_JOB_VALUE || brand.averageJobValue, "AVERAGE_JOB_VALUE", 0, 1000000, false);
  brand.estimatedConversionPercent = numeric(env.ESTIMATED_CONVERSION_PERCENT || brand.estimatedConversionPercent,
    "ESTIMATED_CONVERSION_PERCENT", 0, 100, false);
  brand.reviewReminderDays = numeric(env.REVIEW_REMINDER_DAYS || brand.reviewReminderDays,
    "REVIEW_REMINDER_DAYS", 0, 60);
  brand.ringTimeoutSeconds = numeric(env.RING_TIMEOUT_SECONDS || brand.ringTimeoutSeconds,
    "RING_TIMEOUT_SECONDS", 5, 120);
  brand.screenCalls = bool(env, "SCREEN_CALLS", brand.screenCalls);
  brand.quietHours.enabled = bool(env, "QUIET_HOURS_ENABLED", brand.quietHours.enabled);
  brand.quietHours.start = env.QUIET_HOURS_START || brand.quietHours.start;
  brand.quietHours.end = env.QUIET_HOURS_END || brand.quietHours.end;
  brand.immediateTextBackDuringQuietHours = bool(env, "IMMEDIATE_TEXT_BACK_DURING_QUIET_HOURS",
    brand.immediateTextBackDuringQuietHours);
  brand.reviewChannel = choice(env.REVIEW_CHANNEL || brand.reviewChannel, "REVIEW_CHANNEL", ["sms", "email", "both"]);
  brand.ownerNotifications = choice(env.OWNER_NOTIFICATIONS || brand.ownerNotifications,
    "OWNER_NOTIFICATIONS", ["both", "sms", "email", "none"]);
  brand.showGoogleLinkToEveryone = bool(env, "SHOW_GOOGLE_LINK_TO_EVERYONE", brand.showGoogleLinkToEveryone);

  for (const [key, value] of [["QUIET_HOURS_START", brand.quietHours.start], ["QUIET_HOURS_END", brand.quietHours.end]]) {
    if (!validTime(value)) throw new Error(key + " must use HH:MM, 24-hour time.");
  }
  for (let day = 0; day <= 6; day++) {
    const h = brand.businessHours[day];
    if (h && (!Array.isArray(h) || h.length !== 2 || !validTime(h[0]) || !validTime(h[1]) || h[0] >= h[1])) {
      throw new Error("businessHours for day " + day + " must be [open, close] with open before close, or null.");
    }
  }

  const ownerPhone = normalizePhone(brand.owner.phone);
  const renderUrl = env.RENDER_EXTERNAL_URL || "";
  const port = numeric(env.PORT || 3001, "PORT", 0, 65535);
  let publicUrl = (env.PUBLIC_BASE_URL || renderUrl || "http://localhost:" + port).replace(/\/+$/, "");
  let googleReviewUrl = env.GOOGLE_REVIEW_URL || "";

  if (env.WEBHOOK_SECRET && live && env.WEBHOOK_SECRET.length < 24) {
    throw new Error("Live WEBHOOK_SECRET must contain at least 24 characters.");
  }
  if (live) {
    requireEnv(["OWNER_PHONE", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "GOOGLE_REVIEW_URL"]);
    if (!env.PUBLIC_BASE_URL && !renderUrl) throw new Error("Live mode requires PUBLIC_BASE_URL.");
    if (sms !== "twilio") throw new Error("Live mode requires SMS_PROVIDER=twilio for calls and text-backs.");
    if (!ownerPhone) throw new Error("Owner phone is invalid. Set OWNER_PHONE.");
    if (!normalizePhone(env.TWILIO_FROM_NUMBER)) throw new Error("TWILIO_FROM_NUMBER is invalid.");
    if (ownerPhone === normalizePhone(env.TWILIO_FROM_NUMBER)) {
      throw new Error("OWNER_PHONE must differ from TWILIO_FROM_NUMBER to avoid a forwarding loop.");
    }
    if (email !== "disabled") {
      if (["resend", "smtp"].includes(email)) requireEnv(["EMAIL_FROM"]);
      if (["both", "email"].includes(brand.ownerNotifications)) {
        requireEnv(["OWNER_EMAIL"]);
        if (!validEmail(brand.owner.email)) throw new Error("Owner email is invalid. Set OWNER_EMAIL.");
      }
    }
    if (email === "resend") requireEnv(["RESEND_API_KEY"]);
    if (email === "smtp") {
      requireEnv(["SMTP_HOST"]);
      if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) throw new Error("Set both SMTP_USER and SMTP_PASS, or neither.");
    }
    httpUrl(publicUrl, "PUBLIC_BASE_URL", true);
    httpUrl(googleReviewUrl, "GOOGLE_REVIEW_URL", true);
  }
  const base = httpUrl(publicUrl, "PUBLIC_BASE_URL");
  if (base.pathname !== "/" || base.search || base.hash) throw new Error("PUBLIC_BASE_URL must be an origin without a path.");
  publicUrl = base.origin;
  if (googleReviewUrl) httpUrl(googleReviewUrl, "GOOGLE_REVIEW_URL");

  const storage = choice(env.STORAGE || "sqlite", "STORAGE", ["sqlite", "json"]);
  const dataDir = path.resolve(ROOT, env.DATA_DIR || "data");
  const seed = bool(env, "SEED_DEMO_DATA", false);
  if (seed && live) throw new Error("SEED_DEMO_DATA cannot be enabled in live mode.");
  if (env.EMAIL_FROM && /[\r\n]/.test(env.EMAIL_FROM)) throw new Error("EMAIL_FROM contains invalid characters.");

  return {
    mode, live, brand, sms, email, env,
    host: env.HOST || "0.0.0.0",
    port,
    publicUrl,
    explicitPublicUrl: Boolean(env.PUBLIC_BASE_URL || renderUrl),
    googleReviewUrl: googleReviewUrl || publicUrl + "/demo/google-review",
    username: env.DASHBOARD_USER || "owner",
    password,
    storage,
    dataFile: path.join(dataDir, storage === "sqlite" ? "missed-call-reviews.sqlite" : "missed-call-reviews.json"),
    webhookSecret: env.WEBHOOK_SECRET || "",
    trustProxy: bool(env, "TRUST_PROXY", false),
    seed,
    dailyLimit: numeric(env.MAX_CUSTOMER_MESSAGES_PER_DAY || 300, "MAX_CUSTOMER_MESSAGES_PER_DAY", 1, 100000),
    smsPrefixes: list(env.SMS_ALLOWED_PREFIXES || "+1"),
    timeoutMs: numeric(env.PROVIDER_TIMEOUT_MS || 6000, "PROVIDER_TIMEOUT_MS", 100, 120000),
    ownerPhone,
  };
}
