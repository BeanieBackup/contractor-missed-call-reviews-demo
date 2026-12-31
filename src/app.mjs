import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT, HttpError, DEMO_PASSWORD, escapeHtml as esc, normalizePhone, validEmail } from "./settings.mjs";
import { createStorage } from "./storage.mjs";
import { createProviders } from "./providers.mjs";
import { createService } from "./service.mjs";
import { seedDemo } from "./seed-data.mjs";

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const equal = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

export function twilioSignature(authToken, url, params) {
  let data = url;
  const keys = [...new Set(params.keys())].sort();
  for (const k of keys) {
    for (const v of [...new Set(params.getAll(k))].sort()) data += k + v;
  }
  return crypto.createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

function limiter(limit, windowMs) {
  const hits = new Map();
  return {
    check(key) {
      const e = hits.get(key);
      return !e || e.reset <= Date.now() || e.count < limit;
    },
    hit(key) {
      const now = Date.now();
      if (hits.size > 10000) {
        for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
        if (hits.size > 10000) hits.delete(hits.keys().next().value);
      }
      let e = hits.get(key);
      if (!e || e.reset <= now) e = { count: 0, reset: now + windowMs };
      e.count++;
      hits.set(key, e);
    },
    clear(key) { hits.delete(key); },
  };
}

async function readRaw(req, max = 64 * 1024) {
  if (Number(req.headers["content-length"] || 0) > max) {
    req.resume();
    throw new HttpError(413, "Request body is too large.");
  }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new HttpError(413, "Request body is too large.");
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readBody(req, max) {
  const raw = await readRaw(req, max);
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  try {
    let body;
    if (type === "application/json") body = JSON.parse(raw);
    else if (type === "application/x-www-form-urlencoded") body = Object.fromEntries(new URLSearchParams(raw));
    else throw new HttpError(415, "Use application/json or a form-encoded request.");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Expected an object.");
    return body;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "Could not read the request body.");
  }
}

export async function createApp(settings, options = {}) {
  const logger = options.logger || console;
  const storage = options.storage || await createStorage(settings);
  let providers;
  try {
    providers = options.providers || createProviders(settings, { fetchImpl: options.fetchImpl || fetch, logger });
  } catch (e) {
    storage.close();
    throw e;
  }
  const service = createService({ settings, storage, providers, logger, clock: options.clock });
  service.recover();
  if (settings.seed && !["calls", "jobs", "threads", "messages"].some((k) => storage.list(k).length)) {
    seedDemo(storage, settings);
  }

  const authLimit = limiter(10, 15 * 60 * 1000);
  const publicLimit = limiter(120, 10 * 60 * 1000);
  const webhookLimit = limiter(300, 10 * 60 * 1000);
  const cookieName = "reviews_session";
  const sessionKey = crypto.createHmac("sha256", settings.env.SESSION_SECRET || crypto.randomBytes(32))
    .update(settings.username + "\0" + settings.password).digest();
  const sign = (v) => crypto.createHmac("sha256", sessionKey).update(v).digest("base64url");
  const files = new Map();
  const types = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".woff": "font/woff", ".svg": "image/svg+xml", ".png": "image/png",
  };
  function loadFile(name) {
    if (!files.has(name)) files.set(name, fs.readFileSync(path.join(ROOT, "src", "public", name)));
    return files.get(name);
  }
  function brandHtml(name) {
    return loadFile(name).toString("utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => {
      const map = {
        company: settings.brand.company.name, shortName: settings.brand.company.shortName,
        wordmark: settings.brand.company.wordmark, trades: settings.brand.company.trades,
      };
      return esc(map[key] || "");
    });
  }
  function validSession(req) {
    const cookies = String(req.headers.cookie || "").split(";");
    const token = cookies.map((c) => c.trim()).find((c) => c.startsWith(cookieName + "="))?.slice(cookieName.length + 1) || "";
    const [expires, nonce, signature] = token.split(".");
    return Boolean(expires && nonce && signature && Number(expires) > Date.now() &&
      equal(signature, sign(expires + "." + nonce)));
  }

  function publicPage(title, content) {
    const c = settings.brand.company;
    return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="robots" content="noindex,nofollow"><title>' + esc(title) + " — " + esc(c.name) + '</title>' +
      '<link rel="icon" href="/assets/icon.svg" type="image/svg+xml"><link rel="icon" href="/assets/brand/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png"><link rel="stylesheet" href="/theme.css">' +
      '<link rel="stylesheet" href="/assets/styles.css"><link rel="stylesheet" href="/assets/app.css"></head>' +
      '<body class="review-body"><header class="review-top"><div class="review-brand">' +
      '<img src="/assets/icon.svg" alt="" width="40" height="40"><span>' + esc(c.name) + "</span></div></header>" +
      '<main class="review-card">' + content + '</main><footer>' + esc(c.name) + " · " + esc(c.phone) +
      "</footer></body></html>";
  }

  function googleLink(job, label = "Leave a Google review") {
    return '<a class="btn outline" href="/r/' + esc(job.token) + '/google">' + esc(label) + "</a>";
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body = "", headers = {}) => {
      if (res.writableEnded) return;
      res.writeHead(status, headers);
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const json = (status, data, headers = {}) =>
      send(status, JSON.stringify(data), { "Content-Type": "application/json; charset=utf-8", ...headers });
    const html = (status, body, headers = {}) => send(status, body, { "Content-Type": types[".html"], ...headers });
    const xml = (body) => send(200, body, { "Content-Type": "text/xml; charset=utf-8" });
    const redirect = (location, status = 302) => send(status, "", { Location: location });
    let isPublicReview = false;

    try {
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname;
      const get = ["GET", "HEAD"].includes(req.method);
      const post = req.method === "POST";
      const origin = req.headers.origin;
      const googleOrigin = new URL(settings.googleReviewUrl).origin;

      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self' " +
        googleOrigin + "; frame-ancestors 'none'");
      if (settings.live) res.setHeader("Strict-Transport-Security", "max-age=31536000");

      let ip = req.socket.remoteAddress || "unknown";
      if (settings.trustProxy) {
        const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
        ip = String(req.headers["cf-connecting-ip"] || forwarded.at(-1) || ip);
      }
      function limit(l) {
        if (!l.check(ip)) throw new HttpError(429, "Too many requests. Please try again later.");
        l.hit(ip);
      }
      function checkOrigin() {
        if (origin) {
          let ok = false;
          try {
            const o = new URL(origin);
            ok = settings.live ? o.origin === settings.publicUrl : o.host === req.headers.host;
          } catch {}
          if (!ok) throw new HttpError(403, "Cross-origin request rejected.");
        }
      }

      if (route === "/healthz" && get) return json(200, { ok: true });

      const twilioRoutes = {
        "/webhooks/twilio/voice": (p) => service.incomingCall(p),
        "/webhooks/twilio/voice/result": (p, q) => service.dialResult(p, q),
        "/webhooks/twilio/voice/leg": (p, q) => service.legStatus(p, q),
        "/webhooks/twilio/voice/status": (p) => service.parentStatus(p),
        "/webhooks/twilio/voice/screen": (p, q) => service.screen(q),
        "/webhooks/twilio/voice/accept": (p, q) => service.accept(p, q),
        "/webhooks/twilio/sms": (p) => service.incomingSms(p),
      };
      if (Object.hasOwn(twilioRoutes, route)) {
        if (!settings.live) throw new HttpError(404, "Twilio webhooks are disabled in demo mode. Use the simulator.");
        if (!post) return json(405, { error: "Use POST." }, { Allow: "POST" });
        const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        if (type !== "application/x-www-form-urlencoded") throw new HttpError(415, "Use a form-encoded request.");
        const params = new URLSearchParams(await readRaw(req));
        const expected = twilioSignature(settings.env.TWILIO_AUTH_TOKEN, settings.publicUrl + req.url, params);
        if (!equal(String(req.headers["x-twilio-signature"] || ""), expected)) {
          throw new HttpError(403, "Invalid Twilio signature.");
        }
        const p = Object.fromEntries(params);
        if (p.AccountSid && p.AccountSid !== settings.env.TWILIO_ACCOUNT_SID) throw new HttpError(403, "Invalid Twilio account.");
        return xml(twilioRoutes[route](p, url.searchParams.get("call") || ""));
      }

      if (["/webhook/jobs", "/webhooks/jobs"].includes(route)) {
        if (!post) return json(405, { error: "Use POST." }, { Allow: "POST" });
        limit(webhookLimit);
        if (!settings.webhookSecret) throw new HttpError(503, "Job webhook is disabled. Set WEBHOOK_SECRET to enable it.");
        const bearer = String(req.headers.authorization || "");
        const supplied = String(req.headers["x-webhook-secret"] || (bearer.startsWith("Bearer ") ? bearer.slice(7) : ""));
        if (!equal(supplied, settings.webhookSecret)) throw new HttpError(401, "Invalid webhook secret.");
        const body = await readBody(req);
        if (body.id === undefined || body.id === null || String(body.id).trim() === "") {
          throw new HttpError(400, "id is required so webhook retries do not send duplicate requests.");
        }
        if (body.status !== undefined && body.status !== "completed") {
          throw new HttpError(400, "Only status=completed is accepted.");
        }
        const result = service.createJob(body, "webhook", true);
        return json(result.duplicate ? 200 : 201, { ok: true, id: result.job.id, duplicate: result.duplicate });
      }

      const review = route.match(/^\/r\/([A-Za-z0-9_-]+)(?:\/(rate|feedback|google))?$/);
      const unsub = route.match(/^\/unsubscribe\/([A-Za-z0-9_-]+)$/);
      if (review || unsub) {
        isPublicReview = true;
        limit(publicLimit);
        if (post) checkOrigin();
      }
      if (review) {
        const [, token, action] = review;
        if (!action && get) {
          const j = service.openReview(token, req.method === "GET");
          const intro = '<p class="eyebrow">Your recent visit</p>';
          const optionalGoogle = settings.brand.showGoogleLinkToEveryone
            ? '<div class="review-optional"><p>You can always share your experience publicly.</p>' + googleLink(j) + "</div>" : "";
          if (!j.rating) {
            const labels = ["Very poor", "Poor", "Okay", "Good", "Excellent"];
            return html(200, publicPage("How did we do?", intro +
              "<h1>How did we do, " + esc(j.name.split(/\s+/)[0]) + "?</h1>" +
              '<p class="review-lead">Thank you for choosing ' + esc(settings.brand.company.name) +
              " for <strong>" + esc(j.service) + "</strong>. Your feedback helps us take better care of our customers.</p>" +
              '<form method="post" action="/r/' + esc(token) + '/rate"><fieldset class="rating-set"><legend>Tap a star to rate your experience</legend>' +
              '<div class="rating-stars">' + [1, 2, 3, 4, 5].map((n) =>
                '<button type="submit" name="rating" value="' + n + '" aria-label="' + n + " star" + (n > 1 ? "s" : "") +
                " — " + labels[n - 1] + '"><span aria-hidden="true">★</span><small>' + n + "</small></button>").join("") +
              '</div><div class="rating-ends"><span>Not great</span><span>Excellent</span></div></fieldset></form>' +
              '<p class="review-small">It takes less than a minute.</p>'));
          }
          if (j.rating >= 4) {
            return html(200, publicPage("Thank you", intro + "<h1>Thank you!</h1>" +
              '<p class="review-lead">We are glad to hear you had a good experience. Would you share it on Google?</p>' +
              '<a class="btn primary full" href="/r/' + esc(token) + '/google">Write a Google review</a>'));
          }
          if (j.feedbackAt) {
            return html(200, publicPage("Feedback received", intro + "<h1>Thank you for telling us.</h1>" +
              '<p class="review-lead">Your private feedback was sent to ' + esc(settings.brand.company.name) +
              ". We appreciate you helping us improve.</p>" + optionalGoogle));
          }
          return html(200, publicPage("Tell us more", intro + "<h1>We're sorry we missed the mark.</h1>" +
            '<p class="review-lead">Tell us what happened. Your message goes directly to ' +
            esc(settings.brand.company.name) + ".</p>" +
            '<form class="stack" method="post" action="/r/' + esc(token) + '/feedback">' +
            '<label>Private feedback<textarea name="feedback" rows="6" maxlength="2000" required placeholder="How could we have made this better?"></textarea></label>' +
            '<button class="btn primary full" type="submit">Send private feedback</button></form>' + optionalGoogle));
        }
        if (action === "rate" && post) {
          const body = await readBody(req);
          const j = service.rate(token, body.rating);
          return redirect(j.rating >= 4 ? settings.googleReviewUrl : "/r/" + token, 303);
        }
        if (action === "feedback" && post) {
          const body = await readBody(req);
          service.feedback(token, body.feedback);
          return redirect("/r/" + token, 303);
        }
        if (action === "google" && get) {
          if (req.method === "HEAD") return redirect(settings.googleReviewUrl);
          if (!settings.brand.showGoogleLinkToEveryone) {
            const j = service.openReview(token, false);
            if (!j.rating || j.rating < 4) throw new HttpError(404, "Not found.");
          }
          service.googleClick(token);
          return redirect(settings.googleReviewUrl);
        }
        throw new HttpError(405, "Method not allowed.");
      }

      if (unsub) {
        const token = unsub[1];
        if (get) {
          service.jobUnsubscribed(token);
          return html(200, publicPage("Unsubscribe", "<h1>Stop review emails?</h1>" +
            '<p class="review-lead">You will no longer receive review request emails from ' +
            esc(settings.brand.company.name) + ".</p>" +
            '<form method="post" action="/unsubscribe/' + esc(token) + '"><button class="btn primary full">Unsubscribe</button></form>'));
        }
        if (post) {
          service.unsubscribe(token);
          return html(200, publicPage("Unsubscribed", "<h1>You're unsubscribed.</h1>" +
            '<p class="review-lead">You will not receive further review request emails from ' +
            esc(settings.brand.company.name) + ".</p>"));
        }
      }

      if (route === "/demo/google-review" && get && !settings.live) {
        return html(200, publicPage("Demo Google review", '<p class="eyebrow">Demo only</p><h1>This would open Google.</h1>' +
          '<p class="review-lead">In live mode, a 4- or 5-star rating redirects the customer to the business\'s Google review page. ' +
          "This demo does not publish a review.</p>"));
      }

      if (route === "/theme.css" && get) {
        const colors = Object.entries(settings.brand.colors)
          .filter(([k, v]) => /^[a-zA-Z]+$/.test(k) && /^#[0-9a-fA-F]{3,8}$/.test(v))
          .map(([k, v]) => "--" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + v + ";").join("");
        return send(200, ":root{" + colors + "}", { "Content-Type": types[".css"] });
      }

      const assets = {
        "/assets/styles.css": "styles.css",
        "/assets/app.css": "app.css",
        "/assets/login.js": "login.js",
        "/assets/icon.svg": "icon.svg",
        "/assets/brand/favicon-32.png": "brand/favicon-32.png",
        "/assets/brand/apple-touch-icon.png": "brand/apple-touch-icon.png",
        "/assets/brand/og-image.png": "brand/og-image.png",
        "/assets/fonts/dm-sans.woff": "fonts/dm-sans.woff",
        "/assets/fonts/dm-serif.woff": "fonts/dm-serif.woff",
      };
      if (get && Object.hasOwn(assets, route)) {
        const name = assets[route];
        return send(200, loadFile(name), { "Content-Type": types[path.extname(name)] });
      }
      if (route === "/api/public-info" && get) {
        const showDemo = !settings.live && settings.password === DEMO_PASSWORD && settings.username === "owner";
        return json(200, { demo: showDemo, ...(showDemo ? { username: "owner", password: DEMO_PASSWORD } : {}) });
      }

      function mutation() {
        if (req.headers["x-requested-with"] !== "reviews-dashboard") throw new HttpError(403, "Missing dashboard request header.");
        checkOrigin();
      }
      const cookie = (value, maxAge) => cookieName + "=" + value +
        "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + maxAge +
        (settings.live || req.socket.encrypted ? "; Secure" : "");

      if (route === "/api/login" && post) {
        mutation();
        if (!authLimit.check(ip)) throw new HttpError(429, "Too many sign-in attempts. Try again in 15 minutes.");
        const body = await readBody(req);
        if (!equal(String(body.username ?? ""), settings.username) || !equal(String(body.password ?? ""), settings.password)) {
          authLimit.hit(ip);
          throw new HttpError(401, "Incorrect username or password.");
        }
        authLimit.clear(ip);
        const value = (Date.now() + 12 * 3600000) + "." + crypto.randomBytes(16).toString("hex");
        return json(200, { ok: true }, { "Set-Cookie": cookie(value + "." + sign(value), 43200) });
      }

      let authenticated = validSession(req);
      if (!authenticated && String(req.headers.authorization || "").startsWith("Basic ")) {
        if (!authLimit.check(ip)) throw new HttpError(429, "Too many sign-in attempts. Try again in 15 minutes.");
        const decoded = Buffer.from(req.headers.authorization.slice(6), "base64").toString("utf8");
        const split = decoded.indexOf(":");
        authenticated = split >= 0 && equal(decoded.slice(0, split), settings.username) &&
          equal(decoded.slice(split + 1), settings.password);
        if (!authenticated) authLimit.hit(ip);
      }

      if (["/", "/dashboard", "/login", "/simulator"].includes(route) && get) {
        if (route === "/") return redirect("/dashboard");
        if (!authenticated && route !== "/login") return redirect("/login");
        if (authenticated && route === "/login") return redirect("/dashboard");
        if (route === "/simulator") {
          if (settings.live) throw new HttpError(404, "Not found.");
          return redirect("/dashboard#simulator");
        }
        return html(200, brandHtml(authenticated ? "dashboard.html" : "login.html"));
      }

      if (route.startsWith("/api/") || route === "/assets/dashboard.js") {
        if (!authenticated) throw new HttpError(401, "Please sign in.");
        if (route === "/assets/dashboard.js" && get) return send(200, loadFile("dashboard.js"), { "Content-Type": types[".js"] });
        if (route === "/api/state" && get) {
          return json(200, service.snapshot(url.searchParams.get("period") === "all" ? "all" : "month"));
        }
        if (route === "/api/sample.csv" && get) {
          return send(200,
            "id,name,phone,email,service,channel,sms_consent,email_consent\r\n" +
            "import-001,Alex Morgan,+15555550191,alex@example.com,Furnace tune-up,sms,true,false\r\n" +
            "import-002,Jamie Lee,,jamie@example.com,Drain cleaning,email,false,true\r\n",
            { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="completed-jobs-sample.csv"' });
        }
        if (!post) throw new HttpError(404, "Not found.");
        mutation();
        if (route === "/api/logout") return json(200, { ok: true }, { "Set-Cookie": cookie("", 0) });

        const body = await readBody(req, route === "/api/jobs/import" ? 512 * 1024 : 64 * 1024);
        const done = async (status = 200, data = { ok: true }) => {
          await service.idle();
          return json(status, data);
        };

        if (route === "/api/jobs") {
          const completed = body.status !== "open";
          const r = service.createJob(body, "dashboard", completed);
          return done(r.duplicate ? 200 : 201, { ok: true, id: r.job.id, duplicate: r.duplicate });
        }
        if (route === "/api/jobs/import") {
          return done(200, service.importCsv(body.csv, body.preview !== false));
        }
        if (route === "/api/preferences") {
          return done(200, { preferences: service.updatePreferences(body) });
        }
        if (route === "/api/simulate") {
          if (settings.live) throw new HttpError(403, "The simulator is disabled in live mode.");
          const result = service.simulate(body);
          return done(200, result);
        }
        if (route === "/api/suppressions") {
          const channel = body.channel;
          if (!["sms", "email"].includes(channel)) throw new HttpError(400, "Choose sms or email.");
          const value = channel === "sms" ? normalizePhone(body.value) : String(body.value || "").trim().toLowerCase();
          if (!value || (channel === "email" && !validEmail(value))) throw new HttpError(400, "Invalid contact.");
          service.suppress(channel, value, true, "Recorded by owner");
          return done();
        }

        let m = route.match(/^\/api\/threads\/([a-f0-9-]+)\/(reply|read)$/);
        if (m) {
          if (m[2] === "read") { service.markRead(m[1]); return json(200, { ok: true }); }
          const sent = service.reply(m[1], body);
          await service.idle();
          const current = storage.get("messages", sent.id);
          return json(201, { ok: true, status: current.status, error: current.error });
        }
        m = route.match(/^\/api\/jobs\/([a-f0-9-]+)\/(complete|resolve)$/);
        if (m) {
          if (m[2] === "resolve") { service.resolveFeedback(m[1]); return done(); }
          const r = service.completeJob(m[1], body);
          return done(200, { ok: true, duplicate: r.duplicate });
        }
        m = route.match(/^\/api\/messages\/([a-f0-9-]+)\/retry$/);
        if (m) { service.retry(m[1]); return done(); }
        m = route.match(/^\/api\/calls\/([^/]+)\/recover$/);
        if (m) { service.markRecovered(decodeURIComponent(m[1])); return done(); }
      }
      throw new HttpError(404, "Not found.");
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) logger.error("Request failed:", e?.message || e);
      const message = status === 500 ? "Internal server error." : e.message;
      const headers = status === 429 ? { "Retry-After": "60" } : {};
      if (isPublicReview) {
        return html(status, publicPage("Unable to continue", "<h1>Unable to continue.</h1><p>" + esc(message) + "</p>"), headers);
      }
      return json(status, {
        error: message,
        ...(e instanceof HttpError && e.details ? { details: e.details } : {}),
      }, headers);
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;

  const interval = options.intervalMs ?? 15000;
  const timer = options.autoStart === false ? null : setInterval(() => service.kick(), interval);
  timer?.unref();
  if (options.autoStart !== false) service.kick();

  return {
    server, storage, service,
    async close() {
      if (timer) clearInterval(timer);
      if (server.listening) {
        await new Promise((resolve) => {
          server.close(resolve);
          server.closeIdleConnections();
        });
      }
      await service.close();
      storage.close();
    },
  };
}
