import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { resolve, join } from 'node:path';

export class Store {
  constructor(directory) {
    this.directory = resolve(directory);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    chmodSync(this.directory, 0o700);
    const keyPath = join(this.directory, 'master.key');
    if (!existsSync(keyPath)) {
      if (existsSync(join(this.directory, 'control.sqlite'))) throw Error('The existing control database needs its original master.key. Restore the key before starting.');
      writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' });
    }
    this.key = readFileSync(keyPath);
    if (this.key.length !== 32) throw Error('Invalid control-plane encryption key.');
    this.db = new DatabaseSync(join(this.directory, 'control.sqlite'));
    chmodSync(join(this.directory, 'control.sqlite'), 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, sealed TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS idempotency (actor TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, operation_id TEXT NOT NULL, PRIMARY KEY(actor,key));
      CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (sequence INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);`);
  }
  get(kind, id) { if (typeof id !== 'string' || !id) return null; const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id); return row ? JSON.parse(row.data) : null; }
  list(kind) {
    // The row id is authoritative: inject it into every record so external
    // rows (or migrations) missing the id field never produce id-less objects,
    // and rows whose payload disagrees with their row id resolve predictably.
    return this.db.prepare('SELECT id, data FROM records WHERE kind=? ORDER BY rowid').all(kind).map(row => {
      let value;
      try { value = JSON.parse(row.data); } catch (error) { console.error(`store: dropping unreadable ${kind} record ${row.id}`); return null; }
      if (!value || typeof value !== 'object') { console.error(`store: dropping malformed ${kind} record ${row.id}`); return null; }
      if (value.id !== row.id) { if (value.id) console.error(`store: record ${kind}/${row.id} carried foreign id ${value.id}; using the row id`); value.id = row.id; }
      return value;
    }).filter(Boolean);
  }
  put(kind, record) {
    const value = { ...record, updatedAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data').run(kind, value.id, JSON.stringify(value));
    return value;
  }
  create(kind, fields) { return this.put(kind, { id: `${kind}_${randomUUID()}`, createdAt: new Date().toISOString(), ...fields }); }
  remove(kind, id) { this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id); }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } }
  secret(value, id = `secret_${randomUUID()}`) {
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
    this.db.prepare('INSERT OR REPLACE INTO secrets(id,sealed) VALUES(?,?)').run(id, Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64'));
    return id;
  }
  reveal(id) {
    const row = this.db.prepare('SELECT sealed FROM secrets WHERE id=?').get(id);
    if (!row) throw Error('Required secret is unavailable.');
    const bytes = Buffer.from(row.sealed, 'base64'), cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id)); cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  forget(id) { this.db.prepare('DELETE FROM secrets WHERE id=?').run(id); }
  audit(actor, action, target, result = 'accepted') {
    this.db.prepare('INSERT INTO audit(data) VALUES(?)').run(JSON.stringify({ actor: actor?.id || 'system', action, target, result, at: new Date().toISOString() }));
  }
  audits() { return this.db.prepare('SELECT sequence,data FROM audit ORDER BY sequence DESC LIMIT 200').all().map(row => ({ sequence: row.sequence, ...JSON.parse(row.data) })); }
  redact(value) {
    let text = String(value).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/(mysql|postgres(?:ql)?):\/\/[^\s@]+@/gi, '$1://[redacted]@');
    for (const row of this.db.prepare('SELECT id FROM secrets').all()) {
      const secret = this.reveal(row.id);
      if (secret.length >= 6) text = text.split(secret).join('[redacted]');
    }
    return text.slice(0, 12_000);
  }
  close() { if (!this.closed) { this.db.close(); this.closed = true; } }
}
