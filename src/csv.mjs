import { HttpError } from "./settings.mjs";

export function parseCsv(input) {
  if (typeof input !== "string" || !input.trim()) throw new HttpError(400, "Provide a CSV file or paste CSV text.");
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows = [];
  let row = [], cell = "", quoted = false, closed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; closed = true; }
      } else cell += c;
      continue;
    }
    if (c === '"') {
      if (cell || closed) throw new HttpError(400, "CSV contains an unexpected quote.");
      quoted = true;
    } else if (c === ",") {
      row.push(cell); cell = ""; closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = []; cell = ""; closed = false;
    } else {
      if (closed) throw new HttpError(400, "CSV contains characters after a closing quote.");
      cell += c;
    }
  }
  if (quoted) throw new HttpError(400, "CSV contains an unclosed quoted field.");
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  if (rows.length < 2) throw new HttpError(400, "CSV needs a header and at least one data row.");
  if (rows.length > 501) throw new HttpError(400, "Import at most 500 rows at a time.");
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const allowed = ["id", "name", "phone", "email", "service", "channel", "sms_consent", "email_consent"];
  if (new Set(headers).size !== headers.length) throw new HttpError(400, "CSV contains duplicate column names.");
  const unknown = headers.filter((h) => !allowed.includes(h));
  if (unknown.length) throw new HttpError(400, "Unknown CSV columns: " + unknown.join(", ") + ".");
  for (const required of ["id", "name"]) {
    if (!headers.includes(required)) throw new HttpError(400, "CSV requires the column: " + required + ".");
  }
  return rows.slice(1).map((r, i) => {
    if (r.length !== headers.length) {
      return { row: i + 2, error: "Expected " + headers.length + " columns, received " + r.length + "." };
    }
    return { row: i + 2, data: Object.fromEntries(headers.map((h, j) => [h, r[j]])) };
  });
}
