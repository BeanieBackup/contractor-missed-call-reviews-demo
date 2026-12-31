import { randomUUID } from "node:crypto";
import { createSmtpProvider } from "./smtp.mjs";

// Register additional providers here. A provider implements:
// { name: string, send(message): Promise<{ id?: string }> }
export const smsProviders = new Map();
export const emailProviders = new Map();

async function request(fetchImpl, url, options, timeoutMs, label) {
  const response = await fetchImpl(url, {
    ...options,
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = {};
  try { data = await response.json(); } catch { /* Some providers return an empty body. */ }
  if (!response.ok) {
    // Do not store provider response bodies: they can contain personal data.
    const code = data && (typeof data.code === "number" || typeof data.name === "string")
      ? " (" + String(data.code ?? data.name).slice(0, 60) + ")" : "";
    throw new Error(label + " returned HTTP " + response.status + code + ".");
  }
  return data || {};
}

function consoleProvider(settings, { logger }) {
  return {
    name: "console",
    async send(msg) {
      logger.log(JSON.stringify({
        type: "simulated-message",
        audience: msg.audience,
        channel: msg.channel,
        to: msg.to,
        subject: msg.subject || undefined,
        body: msg.body,
      }));
      return { id: "demo-" + randomUUID() };
    },
  };
}

export function registerProvider(channel, name, factory) {
  if (channel !== "sms" && channel !== "email") throw new Error("Channel must be sms or email.");
  (channel === "sms" ? smsProviders : emailProviders).set(name, factory);
}

registerProvider("sms", "console", consoleProvider);
registerProvider("email", "console", consoleProvider);

registerProvider("sms", "twilio", (settings, { fetchImpl }) => ({
  name: "twilio",
  async send(msg) {
    const env = settings.env;
    const params = new URLSearchParams({ To: msg.to, Body: msg.body });
    if (env.TWILIO_MESSAGING_SERVICE_SID) params.set("MessagingServiceSid", env.TWILIO_MESSAGING_SERVICE_SID);
    else params.set("From", env.TWILIO_FROM_NUMBER);
    const auth = Buffer.from(env.TWILIO_ACCOUNT_SID + ":" + env.TWILIO_AUTH_TOKEN).toString("base64");
    const data = await request(fetchImpl,
      "https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(env.TWILIO_ACCOUNT_SID) + "/Messages.json",
      {
        headers: { Authorization: "Basic " + auth, "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      }, settings.timeoutMs, "Twilio");
    if (["failed", "undelivered"].includes(data.status)) throw new Error("Twilio reported " + data.status + ".");
    return { id: data.sid };
  },
}));

const escape = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

registerProvider("email", "resend", (settings, { fetchImpl }) => ({
  name: "resend",
  async send(msg) {
    const { brand } = settings;
    const env = settings.env;
    const html = '<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:' +
      escape(brand.colors.text) + '"><div style="background:' + escape(brand.colors.primary) +
      ';color:#fff;padding:22px 26px;font-size:22px">' + escape(brand.company.name) +
      '</div><div style="padding:26px;background:' + escape(brand.colors.background) +
      ';line-height:1.6">' + msg.body.split("\n\n").map((p) =>
        "<p>" + escape(p).replace(/\n/g, "<br>") + "</p>").join("") + "</div></div>";
    const rawFrom = env.EMAIL_FROM;
    const from = rawFrom.includes("<") ? rawFrom : brand.company.name.replace(/[<>"\r\n]/g, "") + " <" + rawFrom + ">";
    const payload = { from, to: [msg.to], subject: msg.subject, text: msg.body, html };
    if (msg.replyTo) payload.reply_to = msg.replyTo;
    if (msg.unsubscribeUrl) payload.headers = {
      "List-Unsubscribe": "<" + msg.unsubscribeUrl + ">",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
    const data = await request(fetchImpl, "https://api.resend.com/emails", {
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
        ...(msg.idempotencyKey ? { "Idempotency-Key": msg.idempotencyKey } : {}),
      },
      body: JSON.stringify(payload),
    }, settings.timeoutMs, "Resend");
    return { id: data.id };
  },
}));

registerProvider("email", "smtp", (settings) => createSmtpProvider(settings));

export function createProviders(settings, { fetchImpl = fetch, logger = console } = {}) {
  const make = (registry, name, channel) => {
    if (name === "disabled") return { name: "disabled", disabled: true };
    const factory = registry.get(name);
    if (!factory) throw new Error("Unknown " + channel + " provider: " + name);
    return factory(settings, { fetchImpl, logger });
  };
  return {
    sms: make(smsProviders, settings.sms, "sms"),
    email: make(emailProviders, settings.email, "email"),
  };
}
