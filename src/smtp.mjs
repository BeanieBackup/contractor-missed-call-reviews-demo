import net from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { validEmail } from "./settings.mjs";

function address(value) {
  const v = String(value || "").trim();
  const m = v.match(/^[^<>\r\n]*<([^<>\r\n]+)>$/);
  const addr = m ? m[1].trim() : v;
  if (!validEmail(addr) || /[\r\n]/.test(v)) throw new Error("Invalid SMTP email address.");
  return addr;
}

function encodedHeader(value) {
  const s = String(value || "").replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words = [];
  let chunk = "";
  for (const c of s) {
    if (Buffer.byteLength(chunk + c) > 42) {
      words.push("=?UTF-8?B?" + Buffer.from(chunk).toString("base64") + "?=");
      chunk = "";
    }
    chunk += c;
  }
  if (chunk) words.push("=?UTF-8?B?" + Buffer.from(chunk).toString("base64") + "?=");
  return words.join("\r\n ");
}

export function createSmtpProvider(settings) {
  const env = settings.env;
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : Number(env.SMTP_PORT || 587) === 465;
  const port = Number(env.SMTP_PORT || (secure ? 465 : 587));
  const host = env.SMTP_HOST;
  // Only intended for a local mail catcher. Never allow plaintext authentication remotely.
  const allowLocalPlain = env.SMTP_ALLOW_LOCAL_PLAINTEXT === "true" &&
    ["localhost", "127.0.0.1", "::1"].includes(host);

  return {
    name: "smtp",
    async send(msg) {
      const from = address(env.EMAIL_FROM);
      const to = address(msg.to);
      const id = randomUUID();
      let socket;
      let buffer = "";
      let failure = null;
      let waiter = null;
      let responses = [];
      let encrypted = secure;

      const fail = (err) => {
        failure ||= err;
        if (waiter) { const w = waiter; waiter = null; w.reject(failure); }
      };
      const onData = (chunk) => {
        buffer += chunk.toString("utf8");
        if (buffer.length > 100000) return fail(new Error("SMTP response too large."));
        while (true) {
          const lines = buffer.split("\r\n");
          let end = -1;
          for (let i = 0; i < lines.length - 1; i++) {
            if (/^\d{3}(?: |$)/.test(lines[i])) { end = i; break; }
          }
          if (end < 0) break;
          const response = lines.slice(0, end + 1).join("\n");
          buffer = lines.slice(end + 1).join("\r\n");
          const result = { code: Number(response.slice(0, 3)), text: response };
          if (waiter) { const w = waiter; waiter = null; w.resolve(result); }
          else responses.push(result);
        }
      };
      const attach = (s) => {
        socket = s;
        s.on("data", onData);
        s.on("error", fail);
        s.on("close", () => { if (s === socket) fail(new Error("SMTP connection closed.")); });
      };
      const read = (codes) => {
        const p = failure ? Promise.reject(failure)
          : responses.length ? Promise.resolve(responses.shift())
          : new Promise((resolve, reject) => { waiter = { resolve, reject }; });
        return p.then((r) => {
          if (!codes.includes(r.code)) throw new Error("SMTP server returned " + r.code + ".");
          return r;
        });
      };
      const command = (text, codes) => {
        const p = read(codes);
        socket.write(text + "\r\n");
        return p;
      };
      const timer = setTimeout(() => {
        fail(new Error("SMTP request timed out."));
        socket?.destroy();
      }, settings.timeoutMs);

      try {
        attach(secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
          : net.connect({ host, port }));
        await read([220]);
        let ehlo = await command("EHLO missed-call-reviews.local", [250]);
        if (!secure) {
          if (/^250[- ]STARTTLS(?:\s|$)/im.test(ehlo.text)) {
            await command("STARTTLS", [220]);
            const plain = socket;
            plain.removeListener("data", onData);
            responses = [];
            buffer = "";
            attach(tls.connect({ socket: plain, servername: net.isIP(host) ? undefined : host }));
            encrypted = true;
            ehlo = await command("EHLO missed-call-reviews.local", [250]);
          } else if (!allowLocalPlain) {
            throw new Error("SMTP server does not support TLS.");
          }
        }
        if (env.SMTP_USER) {
          if (!encrypted && !allowLocalPlain) throw new Error("Refusing unencrypted SMTP authentication.");
          if (/AUTH[ =].*\bPLAIN\b/i.test(ehlo.text) || !/AUTH[ =].*\bLOGIN\b/i.test(ehlo.text)) {
            const token = Buffer.from("\0" + env.SMTP_USER + "\0" + env.SMTP_PASS).toString("base64");
            await command("AUTH PLAIN " + token, [235]);
          } else {
            await command("AUTH LOGIN", [334]);
            await command(Buffer.from(env.SMTP_USER).toString("base64"), [334]);
            await command(Buffer.from(env.SMTP_PASS).toString("base64"), [235]);
          }
        }
        await command("MAIL FROM:<" + from + ">", [250]);
        await command("RCPT TO:<" + to + ">", [250, 251]);
        await command("DATA", [354]);
        const headers = [
          'From: ' + encodedHeader(settings.brand.company.name) + " <" + from + ">",
          "To: <" + to + ">",
          "Subject: " + encodedHeader(msg.subject),
          "Date: " + new Date().toUTCString(),
          "Message-ID: <" + id + "@" + from.split("@")[1] + ">",
          "MIME-Version: 1.0",
          'Content-Type: text/plain; charset="UTF-8"',
          "Content-Transfer-Encoding: base64",
        ];
        if (msg.replyTo) headers.push("Reply-To: <" + address(msg.replyTo) + ">");
        if (msg.unsubscribeUrl && !/[\r\n]/.test(msg.unsubscribeUrl)) {
          headers.push("List-Unsubscribe: <" + msg.unsubscribeUrl + ">", "List-Unsubscribe-Post: List-Unsubscribe=One-Click");
        }
        const body = Buffer.from(msg.body, "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") || "";
        await command(headers.join("\r\n") + "\r\n\r\n" + body + "\r\n.", [250]);
        socket.write("QUIT\r\n");
        return { id: "<" + id + "@" + from.split("@")[1] + ">" };
      } finally {
        clearTimeout(timer);
        if (socket) {
          const s = socket;
          socket = null;
          s.destroy();
        }
      }
    },
  };
}
