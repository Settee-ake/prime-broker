import {
  createDefaultCollateralBalances,
  type CollateralBalances,
} from "./credit.js";
import { createEmptyPositions } from "./margin.js";
import { createLedgerBackendFromEnv, type LedgerBackend } from "./storage.js";
import type { ExecutionReceipt, MarketSymbol } from "./types.js";

/** Paper accounts start with $10k demo USDC; live accounts start empty. */
export function startingCollateralUsd(): number {
  return process.env.PRIME_EXECUTION_MODE === "live" ? 0 : 10_000;
}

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
  /** Privy user (DID) that owns this wallet, set the first time they act on it. */
  privyUserId?: string;
  /** Whether `owner` is the user's Privy embedded wallet or an external wallet. */
  walletKind?: "embedded" | "external";
  /** Unix ms when the wallet was first bound to the Privy user. */
  linkedAt?: number;
}

export class AccountStore {
  private accounts = new Map<string, StoredUserLedger>();
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  readonly backend: LedgerBackend;
  private readonly flushDelayMs: number;

  constructor(opts: { backend?: LedgerBackend; flushDelayMs?: number } = {}) {
    this.backend = opts.backend ?? createLedgerBackendFromEnv();
    this.flushDelayMs = opts.flushDelayMs ?? 250;
  }

  /** Loads all ledgers from the configured backend. Call once before serving traffic. */
  async init(): Promise<void> {
    const raw = await this.backend.loadAll();
    this.hydrate(raw);
  }

  private hydrate(raw: Record<string, StoredUserLedger>) {
    {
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
    }
  }

  /**
   * Schedules a debounced write-behind of all ledgers to the backend. Callers mutate
   * ledgers in place and then call save(), so bursts of updates coalesce into one write.
   */
  save() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, this.flushDelayMs);
  }

  /** Writes all ledgers now (serialized: one write in flight at a time). */
  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    while (this.flushing) await this.flushing;
    const snapshot = JSON.parse(JSON.stringify(Array.from(this.accounts.values()))) as StoredUserLedger[];
    this.flushing = this.backend
      .saveAll(snapshot)
      .catch((err) => {
        console.warn(`[accountStore] ${this.backend.name} write failed:`, err instanceof Error ? err.message : err);
      })
      .finally(() => {
        this.flushing = null;
      });
    await this.flushing;
  }

  getAllLedgers(): StoredUserLedger[] {
    return Array.from(this.accounts.values());
  }

  getOrCreate(owner: string, initialCollateralUsd = startingCollateralUsd()): StoredUserLedger {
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

  /**
   * Maps a Privy user to the engine account of one of their Solana wallets. Each wallet
   * is its own engine account (and on-chain margin PDA); a user with an embedded and an
   * external wallet has two accounts. Returns true when the mapping changed.
   */
  linkPrivyWallet(owner: string, privyUserId: string, walletKind: "embedded" | "external"): boolean {
    const ledger = this.getOrCreate(owner);
    if (ledger.privyUserId === privyUserId && ledger.walletKind === walletKind) return false;
    ledger.privyUserId = privyUserId;
    ledger.walletKind = walletKind;
    ledger.linkedAt = ledger.linkedAt ?? Date.now();
    this.save();
    return true;
  }

  /** Engine accounts already mapped to a Privy user. */
  accountsForPrivyUser(privyUserId: string): StoredUserLedger[] {
    return this.getAllLedgers().filter((l) => l.privyUserId === privyUserId);
  }

  has(owner: string): boolean {
    return this.accounts.has(owner.trim());
  }

  reset(owner: string, initialCollateralUsd = startingCollateralUsd()): StoredUserLedger {
    const key = owner.trim();
    const prev = this.accounts.get(key);
    const fresh: StoredUserLedger = {
      owner: key,
      collateralUsd: initialCollateralUsd,
      collateralBalances: createDefaultCollateralBalances(initialCollateralUsd),
      borrowedUsdc: 0,
      realizedPnlUsd: 0,
      pacificaNonce: 0,
      positions: createEmptyPositions(),
      recentReceipts: [],
      privyUserId: prev?.privyUserId,
      walletKind: prev?.walletKind,
      linkedAt: prev?.linkedAt,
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
