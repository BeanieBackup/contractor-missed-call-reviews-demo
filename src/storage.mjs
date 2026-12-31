import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Generic document storage keeps calls, conversations, messages, and jobs in one database.
// Demo and live records are always stored separately.
export async function createStorage(settings) {
  if (settings.storage === "json") return jsonStorage(settings);
  return sqliteStorage(settings);
}

function prepare(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
}

// In-memory copies are reloaded from SQLite on startup. Each write is committed immediately.
async function sqliteStorage(settings) {
  prepare(settings.dataFile);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(settings.dataFile);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (mode TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(mode,kind,id));");
  const put = db.prepare("INSERT INTO records(mode,kind,id,data) VALUES(?,?,?,?) ON CONFLICT(mode,kind,id) DO UPDATE SET data=excluded.data");
  const rows = db.prepare("SELECT kind,id,data FROM records WHERE mode=?").all(settings.mode);
  return cached(rows, {
    write(kind, item) { put.run(settings.mode, kind, item.id, JSON.stringify(item)); },
    clear() { db.prepare("DELETE FROM records WHERE mode=?").run(settings.mode); },
    close() { db.close(); },
  });
}

function jsonStorage(settings) {
  const file = settings.dataFile;
  prepare(file);
  let all = [];
  if (file !== ":memory:" && fs.existsSync(file)) {
    all = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(all)) throw new Error("Storage file must contain a JSON array: " + file);
  }
  const key = (r) => JSON.stringify([r.mode, r.kind, r.id]);
  let disk = new Map(all.map((r) => [key(r), r]));
  function commit(next) {
    if (file !== ":memory:") {
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(tmp, JSON.stringify([...next.values()]), { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
    }
    disk = next;
  }
  return cached(all.filter((r) => r.mode === settings.mode), {
    write(kind, item) {
      const r = { mode: settings.mode, kind, id: item.id, data: item };
      const next = new Map(disk);
      next.set(key(r), structuredClone(r));
      commit(next);
    },
    clear() {
      commit(new Map([...disk].filter(([, r]) => r.mode !== settings.mode)));
    },
    close() {},
  });
}

function cached(rows, backend) {
  let kinds = new Map();
  for (const r of rows) {
    if (!kinds.has(r.kind)) kinds.set(r.kind, new Map());
    kinds.get(r.kind).set(r.id, typeof r.data === "string" ? JSON.parse(r.data) : r.data);
  }
  return {
    put(kind, item) {
      backend.write(kind, item);
      if (!kinds.has(kind)) kinds.set(kind, new Map());
      kinds.get(kind).set(item.id, structuredClone(item));
      return structuredClone(item);
    },
    get(kind, id) {
      const item = kinds.get(kind)?.get(id);
      return item ? structuredClone(item) : null;
    },
    list(kind) {
      return [...(kinds.get(kind)?.values() || [])].map((v) => structuredClone(v))
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    },
    clear() { backend.clear(); kinds = new Map(); },
    close() { backend.close(); },
  };
}
