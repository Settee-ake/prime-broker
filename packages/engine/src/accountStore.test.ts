import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AccountStore, type StoredUserLedger } from "./accountStore.js";
import { FileLedgerBackend, createLedgerBackendFromEnv, type LedgerBackend } from "./storage.js";

class MemoryBackend implements LedgerBackend {
  readonly name = "memory";
  data: Record<string, StoredUserLedger> = {};
  writes = 0;
  async loadAll() {
    return JSON.parse(JSON.stringify(this.data));
  }
  async saveAll(ledgers: StoredUserLedger[]) {
    this.writes++;
    for (const l of ledgers) this.data[l.owner] = JSON.parse(JSON.stringify(l));
  }
}

test("ledgers round-trip through a backend and bursts of saves coalesce", async () => {
  const backend = new MemoryBackend();
  const a = new AccountStore({ backend, flushDelayMs: 20 });
  await a.init();
  const l = a.getOrCreate("ownerA", 5_000);
  for (let i = 0; i < 10; i++) {
    l.collateralUsd += 1;
    a.save();
  }
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(backend.writes, 1);

  const b = new AccountStore({ backend });
  await b.init();
  const restored = b.getOrCreate("ownerA");
  assert.equal(restored.collateralUsd, 5_010);
  assert.ok(restored.positions.SOL, "positions are normalized on load");
});

test("file backend writes atomically and reloads", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prime-")), "state.json");
  const a = new AccountStore({ backend: new FileLedgerBackend(file) });
  await a.init();
  a.getOrCreate("ownerB", 1234);
  await a.flush();
  const b = new AccountStore({ backend: new FileLedgerBackend(file) });
  await b.init();
  assert.equal(b.getOrCreate("ownerB").collateralUsd, 1234);
});

test("backend is chosen from env", () => {
  assert.equal(createLedgerBackendFromEnv({ DATABASE_URL: "postgres://x" }).name, "postgres");
  assert.equal(createLedgerBackendFromEnv({ REDIS_URL: "redis://x" }).name, "redis");
  assert.equal(createLedgerBackendFromEnv({}).name, "file");
});
