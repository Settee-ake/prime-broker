import fs from "node:fs";
import path from "node:path";
import type { StoredUserLedger } from "./accountStore.js";

/**
 * Pluggable ledger persistence. The engine keeps the working set in memory and
 * writes behind to one of these backends:
 *   - DATABASE_URL (postgres://...)  -> Postgres table `prime_ledgers` (JSONB per owner)
 *   - REDIS_URL    (redis://...)     -> Redis hash `prime:ledgers` (JSON per owner)
 *   - otherwise                      -> local JSON file (PRIME_STATE_FILE / .prime-state.json)
 */
export interface LedgerBackend {
  readonly name: string;
  loadAll(): Promise<Record<string, StoredUserLedger>>;
  saveAll(ledgers: StoredUserLedger[]): Promise<void>;
  close?(): Promise<void>;
}

export class FileLedgerBackend implements LedgerBackend {
  readonly name = "file";
  constructor(readonly filePath: string) {}

  async loadAll() {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Record<string, StoredUserLedger>;
    } catch {
      return {}; // corrupted state file: start fresh
    }
  }

  async saveAll(ledgers: StoredUserLedger[]) {
    const obj = Object.fromEntries(ledgers.map((l) => [l.owner, l]));
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath); // atomic replace
  }
}

export class PostgresLedgerBackend implements LedgerBackend {
  readonly name = "postgres";
  private pool: import("pg").Pool | null = null;
  constructor(private readonly url: string) {}

  private async getPool() {
    if (!this.pool) {
      const { default: pg } = await import("pg");
      this.pool = new pg.Pool({
        connectionString: this.url,
        max: 4,
        ssl: /sslmode=require|render\.com|neon\.tech|supabase/.test(this.url)
          ? { rejectUnauthorized: false }
          : undefined,
      });
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS prime_ledgers (
          owner      TEXT PRIMARY KEY,
          ledger     JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
    }
    return this.pool;
  }

  async loadAll() {
    const pool = await this.getPool();
    const { rows } = await pool.query<{ owner: string; ledger: StoredUserLedger }>(
      "SELECT owner, ledger FROM prime_ledgers"
    );
    return Object.fromEntries(rows.map((r) => [r.owner, r.ledger]));
  }

  async saveAll(ledgers: StoredUserLedger[]) {
    if (ledgers.length === 0) return;
    const pool = await this.getPool();
    await pool.query(
      `INSERT INTO prime_ledgers (owner, ledger, updated_at)
       SELECT x.owner, x.ledger, now()
       FROM jsonb_to_recordset($1::jsonb) AS x(owner TEXT, ledger JSONB)
       ON CONFLICT (owner) DO UPDATE SET ledger = EXCLUDED.ledger, updated_at = now()`,
      [JSON.stringify(ledgers.map((l) => ({ owner: l.owner, ledger: l })))]
    );
  }

  async close() {
    await this.pool?.end();
  }
}

export class RedisLedgerBackend implements LedgerBackend {
  readonly name = "redis";
  private client: import("ioredis").Redis | null = null;
  constructor(
    private readonly url: string,
    private readonly key = "prime:ledgers"
  ) {}

  private async getClient() {
    if (!this.client) {
      const { Redis } = await import("ioredis");
      this.client = new Redis(this.url, { lazyConnect: false, maxRetriesPerRequest: 3 });
    }
    return this.client;
  }

  async loadAll() {
    const c = await this.getClient();
    const raw = await c.hgetall(this.key);
    const out: Record<string, StoredUserLedger> = {};
    for (const [owner, json] of Object.entries(raw)) {
      try {
        out[owner] = JSON.parse(json) as StoredUserLedger;
      } catch {
        // skip a corrupted entry
      }
    }
    return out;
  }

  async saveAll(ledgers: StoredUserLedger[]) {
    if (ledgers.length === 0) return;
    const c = await this.getClient();
    const flat: string[] = [];
    for (const l of ledgers) flat.push(l.owner, JSON.stringify(l));
    await c.hset(this.key, ...flat);
  }

  async close() {
    await this.client?.quit();
  }
}

export function createLedgerBackendFromEnv(env: NodeJS.ProcessEnv = process.env): LedgerBackend {
  if (env.DATABASE_URL) return new PostgresLedgerBackend(env.DATABASE_URL);
  if (env.REDIS_URL) return new RedisLedgerBackend(env.REDIS_URL);
  return new FileLedgerBackend(
    env.PRIME_STATE_FILE ?? path.resolve(process.cwd(), ".prime-state.json")
  );
}
