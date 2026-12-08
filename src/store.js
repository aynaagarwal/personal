// Tiny JSON-file data store. Good enough for a pilot with a few hundred donors;
// swap for Postgres/Airtable/Google Sheets once the workflow is proven.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_FILE = process.env.DB_FILE || path.resolve("data/db.json");

const EMPTY = () => ({
  zones: [],
  nonprofits: [],
  needs: [],
  donors: [],
  items: [],
  conversations: [],
  volunteers: [],
  runs: [],
  outbox: [],
});

export class Store {
  constructor(file = DEFAULT_FILE) {
    this.file = file;
    this.data = EMPTY();
    if (file !== ":memory:" && fs.existsSync(file)) {
      this.data = { ...EMPTY(), ...JSON.parse(fs.readFileSync(file, "utf8")) };
    }
  }

  save() {
    if (this.file === ":memory:") return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  reset() {
    this.data = EMPTY();
  }

  static id(prefix) {
    return `${prefix}_${crypto.randomBytes(5).toString("hex")}`;
  }

  all(collection) {
    return this.data[collection];
  }

  get(collection, id) {
    return this.data[collection].find((r) => r.id === id) || null;
  }

  find(collection, pred) {
    return this.data[collection].find(pred) || null;
  }

  filter(collection, pred) {
    return this.data[collection].filter(pred);
  }

  insert(collection, record, prefix = collection.slice(0, 3)) {
    const row = { id: record.id || Store.id(prefix), created_at: new Date().toISOString(), ...record };
    this.data[collection].push(row);
    this.save();
    return row;
  }

  update(collection, id, patch) {
    const row = this.get(collection, id);
    if (!row) throw new Error(`${collection}/${id} not found`);
    Object.assign(row, patch, { updated_at: new Date().toISOString() });
    this.save();
    return row;
  }
}

// --- Geography helpers ---------------------------------------------------

export function normalizeZip(text) {
  const m = String(text || "").match(/\b(\d{5})\b/);
  return m ? m[1] : null;
}

export function zoneForZip(store, zip) {
  if (!zip) return null;
  return store.find("zones", (z) => z.zips.includes(zip));
}
