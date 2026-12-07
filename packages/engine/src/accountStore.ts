import fs from "node:fs";
import path from "node:path";
import { createEmptyPositions } from "./margin.js";
import type { ExecutionReceipt, MarketSymbol } from "./types.js";

export interface StoredUserLedger {
  owner: string;
  collateralUsd: number;
  realizedPnlUsd: number;
  pacificaNonce: number;
  positions: ReturnType<typeof createEmptyPositions>;
  recentReceipts: ExecutionReceipt[];
}

const STATE_FILE =
  process.env.PRIME_STATE_FILE ??
  path.resolve(process.cwd(), ".prime-state.json");

export class AccountStore {
  private accounts = new Map<string, StoredUserLedger>();

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(STATE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as Record<
        string,
        StoredUserLedger
      >;
      for (const [owner, ledger] of Object.entries(raw)) {
        // Ensure all 8 markets exist even if state file was created with fewer markets
        const mergedPositions = {
          ...createEmptyPositions(),
          ...ledger.positions,
        };
        this.accounts.set(owner, {
          ...ledger,
          owner,
          positions: mergedPositions,
          recentReceipts: (ledger.recentReceipts ?? []).slice(0, 20),
        });
      }
    } catch {
      // ignore corrupted state file and start fresh
    }
  }

  save() {
    try {
      const obj = Object.fromEntries(this.accounts.entries());
      fs.writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), "utf8");
    } catch {
      // non-fatal if disk write fails
    }
  }

  getOrCreate(owner: string, initialCollateralUsd = 10_000): StoredUserLedger {
    const key = owner.trim();
    let ledger = this.accounts.get(key);
    if (!ledger) {
      ledger = {
        owner: key,
        collateralUsd: initialCollateralUsd,
        realizedPnlUsd: 0,
        pacificaNonce: 0,
        positions: createEmptyPositions(),
        recentReceipts: [],
      };
      this.accounts.set(key, ledger);
      this.save();
    }
    return ledger;
  }

  reset(owner: string, initialCollateralUsd = 10_000): StoredUserLedger {
    const key = owner.trim();
    const fresh: StoredUserLedger = {
      owner: key,
      collateralUsd: initialCollateralUsd,
      realizedPnlUsd: 0,
      pacificaNonce: 0,
      positions: createEmptyPositions(),
      recentReceipts: [],
    };
    this.accounts.set(key, fresh);
    this.save();
    return fresh;
  }

  ensureSymbol(ledger: StoredUserLedger, symbol: MarketSymbol) {
    if (!ledger.positions[symbol]) {
      ledger.positions = { ...createEmptyPositions(), ...ledger.positions };
    }
    return ledger.positions[symbol];
  }
}
