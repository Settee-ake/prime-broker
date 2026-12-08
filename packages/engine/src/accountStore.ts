import fs from "node:fs";
import path from "node:path";
import {
  createDefaultCollateralBalances,
  type CollateralBalances,
} from "./credit.js";
import { createEmptyPositions } from "./margin.js";
import type { ExecutionReceipt, MarketSymbol } from "./types.js";

export interface StoredUserLedger {
  owner: string;
  collateralUsd: number;
  collateralBalances?: CollateralBalances;
  borrowedUsdc?: number;
  realizedPnlUsd: number;
  pacificaNonce: number;
  positions: ReturnType<typeof createEmptyPositions>;
  recentReceipts: ExecutionReceipt[];
  /** Signatures of wallet-signed vault txs already applied to this ledger (dedupe). */
  processedVaultTxs?: string[];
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
        // Ensure all 24 markets and 4 venue leg fields exist even when migrating older state
        const empty = createEmptyPositions();
        for (const [sym, pos] of Object.entries(ledger.positions ?? {})) {
          if (sym in empty && pos) {
            const key = sym as MarketSymbol;
            empty[key] = {
              ...empty[key],
              ...pos,
              backpackBase: pos.backpackBase ?? 0,
              backpackEntry: pos.backpackEntry ?? 0,
              imperialBase: pos.imperialBase ?? 0,
              imperialEntry: pos.imperialEntry ?? 0,
            };
          }
        }
        this.accounts.set(owner, {
          ...ledger,
          owner,
          collateralBalances: {
            ...createDefaultCollateralBalances(ledger.collateralUsd ?? 10_000),
            ...(ledger.collateralBalances ?? {}),
            USDC: ledger.collateralBalances?.USDC ?? ledger.collateralUsd ?? 10_000,
          },
          borrowedUsdc: ledger.borrowedUsdc ?? 0,
          positions: empty,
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

  getAllLedgers(): StoredUserLedger[] {
    return Array.from(this.accounts.values());
  }

  getOrCreate(owner: string, initialCollateralUsd = 10_000): StoredUserLedger {
    const key = owner.trim();
    let ledger = this.accounts.get(key);
    if (!ledger) {
      ledger = {
        owner: key,
        collateralUsd: initialCollateralUsd,
        collateralBalances: createDefaultCollateralBalances(initialCollateralUsd),
        borrowedUsdc: 0,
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
      collateralBalances: createDefaultCollateralBalances(initialCollateralUsd),
      borrowedUsdc: 0,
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
