import "./env.js";
import cors from "cors";
import express from "express";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, Transaction } from "@solana/web3.js";
import { WebSocketServer, type WebSocket } from "ws";

import { AccountStore, type StoredUserLedger } from "./accountStore.js";
import { readPrivyConfig, resolvePrivyIdentity, verifyPrivyAuthHeader } from "./auth.js";
import { identityTokenOf, requireWriteAuth, resolveAuthMode } from "./authMiddleware.js";
import { createSolanaRpcRelay, readWalletBalances } from "./walletRoutes.js";
import { emptyVenueBook, mergeUnifiedBook } from "./book.js";
import {
  COLLATERAL_ASSETS,
  computePrimeCreditSummary,
  createDefaultCollateralBalances,
  resolveCollateralPrice,
  type CollateralAsset,
} from "./credit.js";
import { executeProtectedLegs, type ProtectedExecutionOutcome } from "./execution.js";
import { resolveExecutionPolicy, routableVenues } from "./executionPolicy.js";
import { fetchBackpackBook } from "./feeds/backpack.js";
import { fetchBulletBook } from "./feeds/bullet.js";
import { fetchGmtradeBook } from "./feeds/gmtrade.js";
import { fetchJupiterBook } from "./feeds/jupiter.js";
import { venueListsMarket } from "./feeds/listings.js";
import { fetchVelocityBook } from "./feeds/velocity.js";
import { fetchFundingArbScanner } from "./feeds/funding.js";
import { fetchImperialBook } from "./feeds/imperial.js";
import { fetchCompositeKlines, type KlineInterval } from "./feeds/klines.js";
import { fetchPacificaBook } from "./feeds/pacifica.js";
import { fetchPhoenixBook } from "./feeds/phoenix.js";
import { computeMarginSummary, getVenueLeg, netVenueBase, setVenueLeg } from "./margin.js";
import { ensureCreditFields, marginCollateralUsd, primeCredit, primeMargin } from "./primeAccount.js";
import { PrimeRiskEngine, openNotionalByVenue } from "./risk.js";
import { computeSmartRoute, savingsReceipt } from "./router.js";
import { capBreaches, resolveVenueCaps, routeWithinCaps } from "./custody.js";
import { SolvencyAttestor, type AssetLine } from "./solvency.js";
import { buildVaultCollateralTx, decodeVaultCollateralTx } from "./vaultTx.js";
import {
  PRIME_VAULT_PROGRAM_ID,
  SolanaPrimeVaultClient,
  deriveMarginPda,
  explorerTxUrl,
} from "./solanaVault.js";
import { TOKEN_MAP, TOKEN_REGISTRY } from "./tokens.js";
import {
  ALL_VENUES,
  type CrossVenuePosition,
  type ExecutionReceipt,
  type MarketSymbol,
  type PrimeAccountState,
  type RouteLeg,
  type SavingsReceipt,
  type Side,
  SUPPORTED_MARKETS,
  type UnifiedBook,
  VENUE_META,
  VENUE_TAKER_FEE_BPS,
  type VenueBookSnapshot,
  type VenueId,
} from "./types.js";

const PORT = Number(process.env.PORT ?? 8787);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 2500);

const books = new Map<MarketSymbol, UnifiedBook>();
const solanaVault = new SolanaPrimeVaultClient();
const accountStore = new AccountStore();
const riskEngine = new PrimeRiskEngine();
const solvency = new SolvencyAttestor();
const SOLVENCY_EPOCH_MS = Number(process.env.SOLVENCY_EPOCH_MS ?? 60_000);

function resolveOwner(raw?: unknown): string {
  if (typeof raw === "string" && raw.trim().length >= 32) {
    return raw.trim();
  }
  return solanaVault.status.keeperPubkey;
}

function safeMarginPdaForOwner(owner: string): string {
  try {
    return deriveMarginPda(new PublicKey(owner))[0].toBase58();
  } catch {
    return solanaVault.status.marginPda;
  }
}

function getMarks(): Partial<Record<MarketSymbol, number>> {
  const marks: Partial<Record<MarketSymbol, number>> = {};
  for (const sym of SUPPORTED_MARKETS) {
    const b = books.get(sym);
    if (b && b.midPrice > 0) marks[sym] = b.midPrice;
  }
  return marks;
}

function pacificaNetwork(): "testnet" | "mainnet" {
  const endpoint =
    process.env.PACIFICA_API_BASE ?? process.env.PACIFICA_TESTNET_API ?? "https://test-api.pacifica.fi/api/v1";
  return endpoint.includes("test-api") ? "testnet" : "mainnet";
}

function getEffectiveCollateralUsd(ledger: StoredUserLedger, marks: Partial<Record<MarketSymbol, number>>): number {
  return marginCollateralUsd(ledger, marks);
}

function getAccountSnapshot(ownerRaw?: unknown): PrimeAccountState {
  const owner = resolveOwner(ownerRaw);
  const ledger = accountStore.getOrCreate(owner);
  const s = solanaVault.status;
  const marks = getMarks();
  const effectiveCollateral = getEffectiveCollateralUsd(ledger, marks);
  const margin = computeMarginSummary(
    effectiveCollateral,
    ledger.realizedPnlUsd,
    ledger.positions,
    marks
  );
  return {
    owner,
    programId: s.programId,
    vaultPda: s.vaultPda,
    marginPda: safeMarginPdaForOwner(owner),
    phoenixAuthorityPda: s.phoenixAuthorityPda,
    solanaConnected: s.ready,
    solanaCluster: s.cluster,
    collateralUsd: effectiveCollateral,
    realizedPnlUsd: ledger.realizedPnlUsd,
    pacificaNonce: ledger.pacificaNonce,
    positions: ledger.positions,
    recentReceipts: ledger.recentReceipts,
    margin,
  };
}

interface AttestableFill {
  venue: VenueId;
  baseDelta: number;
  fillPrice: number;
  /** Realized PnL minus fees: what this fill changes the owner's USDC collateral by. */
  collateralDeltaUsd: number;
}

function applyFillToPosition(
  ledger: StoredUserLedger,
  symbol: MarketSymbol,
  venue: VenueId,
  signedBaseDelta: number,
  fillPrice: number,
  feeUsd: number
): AttestableFill {
  const pos = accountStore.ensureSymbol(ledger, symbol);
  ledger.collateralUsd -= feeUsd;
  let realized = 0;

  const { base: prev, entry: prevEntry } = getVenueLeg(pos, venue);
  const next = prev + signedBaseDelta;
  if (prev !== 0 && Math.sign(prev) !== Math.sign(signedBaseDelta)) {
    const closed = Math.min(Math.abs(prev), Math.abs(signedBaseDelta));
    const pnl = Math.sign(prev) * closed * (fillPrice - prevEntry);
    ledger.realizedPnlUsd += pnl;
    ledger.collateralUsd += pnl;
    realized = pnl;
  }
  if (Math.abs(next) < 1e-9) {
    setVenueLeg(pos, venue, 0, 0);
  } else if (prev === 0 || Math.sign(prev) === Math.sign(signedBaseDelta)) {
    const avgEntry =
      (Math.abs(prev) * prevEntry + Math.abs(signedBaseDelta) * fillPrice) /
      Math.abs(next);
    setVenueLeg(pos, venue, next, avgEntry);
  } else {
    setVenueLeg(
      pos,
      venue,
      next,
      Math.sign(next) !== Math.sign(prev) ? fillPrice : prevEntry
    );
  }
  return { venue, baseDelta: signedBaseDelta, fillPrice, collateralDeltaUsd: realized - feeUsd };
}

/**
 * Live fills are mirrored onto the owner's own on-chain margin PDA so the vault can
 * margin-check withdrawals against real positions. Paper fills never touch the chain.
 */
async function attestOnChain(
  owner: string,
  symbol: MarketSymbol,
  fills: AttestableFill[],
  mode: "paper" | "live"
) {
  if (mode !== "live" || fills.length === 0) return undefined;
  try {
    return (await solanaVault.attestVenueFills(owner, symbol, fills)) ?? undefined;
  } catch (err) {
    console.warn("[prime-vault] on-chain attestation failed:", err);
    return undefined;
  }
}

function savingsSummary(s: SavingsReceipt): string {
  if (s.noSingleVenueCouldFill) return " · no single venue could fill this size";
  if (!s.bestSingleVenue || s.savedUsd < 0.005) return "";
  const name = VENUE_META[s.bestSingleVenue]?.name ?? s.bestSingleVenue;
  return ` · saved ${s.savedBps.toFixed(1)} bps ($${s.savedUsd.toFixed(2)}) vs ${name} alone`;
}

/** Routes an order without pushing any venue past its custody cap. */
function cappedRoute(book: UnifiedBook, side: Side, size: number, venues: VenueId[]) {
  const open = openNotionalByVenue(accountStore.getAllLedgers(), getMarks());
  const caps = resolveVenueCaps();
  return routeWithinCaps(venues, (allowed) => computeSmartRoute(book, side, size, allowed), open, caps);
}

/** Paper-money endpoints (free deposits, resets, test liquidations) are off in live mode. */
function paperOnly(_req: express.Request, res: express.Response, next: express.NextFunction) {
  if (resolveExecutionPolicy().mode === "live") {
    return res.status(403).json({
      error: "Disabled in live mode: deposit and withdraw USDC on-chain through the Prime Vault",
    });
  }
  next();
}

/**
 * Sends a set of venue legs through the execution policy (paper by default, live only when
 * enabled with enforced auth) with slippage breaker + leg-risk auto-unwind. Callers apply
 * fills to the ledger only when this returns ok.
 */
async function sendLegs(
  symbol: MarketSymbol,
  legs: Array<{ leg: RouteLeg; side: Side }>,
  midPrice: number
): Promise<{ outcome: ProtectedExecutionOutcome; mode: "paper" | "live" }> {
  const policy = resolveExecutionPolicy();
  if (policy.mode === "live") {
    const tooBig = legs.find(({ leg }) => leg.size * leg.avgRawPrice > policy.maxLiveNotionalUsd);
    if (tooBig) {
      return {
        mode: "live",
        outcome: {
          ok: false,
          legs: [],
          error: `Live order cap: $${(tooBig.leg.size * tooBig.leg.avgRawPrice).toFixed(0)} on ${tooBig.leg.venue} exceeds $${policy.maxLiveNotionalUsd} per leg`,
          legRisk: {
            maxSlippageBps: 100,
            observedSlippageBps: 0,
            circuitBreakerTripped: false,
            autoUnwindEnabled: true,
            unwindTriggered: false,
            failedVenues: [],
            unwoundLegs: [],
            netResidualDeltaBase: 0,
            recoveryLatencyMs: 0,
          },
        },
      };
    }
  }
  const outcome = await executeProtectedLegs({
    symbol, legs, midPrice, mode: policy.mode, maxSlippageBps: 100 });
  if (outcome.legRisk.unwindTriggered || outcome.legRisk.circuitBreakerTripped) {
    riskEngine.recordLegRiskResult({
      circuitBreakerTripped: outcome.legRisk.circuitBreakerTripped,
      unwindTriggered: outcome.legRisk.unwindTriggered,
      savedNotionalUsd: legs.reduce((s, l) => s + l.leg.size * l.leg.avgRawPrice, 0),
    });
  }
  return { outcome, mode: policy.mode };
}

function venueFillsOf(outcome: ProtectedExecutionOutcome) {
  return outcome.legs.map((l) => ({
    venue: l.venue,
    side: l.side,
    baseSize: l.baseSize,
    mode: l.mode,
    orderId: l.orderId,
  }));
}

const CORE_MARKETS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
const SECONDARY_MARKETS: MarketSymbol[] = SUPPORTED_MARKETS.filter(
  (s) => !CORE_MARKETS.includes(s)
);
let pollCycle = 0;

const lastRefreshAt = new Map<MarketSymbol, number>();
const inflightRefresh = new Map<MarketSymbol, Promise<void>>();

/** Refresh one market; concurrent callers share the same in-flight request. */
function refreshMarket(symbol: MarketSymbol): Promise<void> {
  const running = inflightRefresh.get(symbol);
  if (running) return running;
  const p = fetchMarket(symbol).finally(() => {
    lastRefreshAt.set(symbol, Date.now());
    inflightRefresh.delete(symbol);
  });
  inflightRefresh.set(symbol, p);
  return p;
}

/** Skip markets the fast loop refreshed moments ago. */
function refreshIfStale(symbol: MarketSymbol): Promise<void> {
  const age = Date.now() - (lastRefreshAt.get(symbol) ?? 0);
  return age < POLL_INTERVAL_MS / 2 ? Promise.resolve() : refreshMarket(symbol);
}

async function fetchMarket(symbol: MarketSymbol) {
  // Newer venues are only polled for markets they actually list.
  const listed = (
    venue: VenueId,
    fetcher: (s: MarketSymbol, depth: number) => Promise<VenueBookSnapshot>,
    depth: number
  ) =>
    venueListsMarket(venue, symbol)
      ? fetcher(symbol, depth)
      : Promise.resolve(emptyVenueBook(venue, symbol));
  const [phoenix, pacifica, backpack, imperial, bullet, velocity, jupiter, gmtrade] =
    await Promise.all([
      fetchPhoenixBook(symbol, 20),
      fetchPacificaBook(symbol, 20),
      fetchBackpackBook(symbol, 20),
      fetchImperialBook(symbol, 20),
      listed("bullet", fetchBulletBook, 20),
      listed("velocity", fetchVelocityBook, 20),
      listed("jupiter", fetchJupiterBook, 8),
      listed("gmtrade", fetchGmtradeBook, 8),
    ]);
  books.set(
    symbol,
    mergeUnifiedBook(symbol, phoenix, pacifica, backpack, imperial, 32, {
      bullet,
      velocity,
      jupiter,
      gmtrade,
    })
  );
}

async function refreshAllBooks(forceAll = false) {
  pollCycle += 1;
  await Promise.all(CORE_MARKETS.map((s) => refreshIfStale(s)));
  if (forceAll) {
    for (let i = 0; i < SECONDARY_MARKETS.length; i += 4) {
      await Promise.all(
        SECONDARY_MARKETS.slice(i, i + 4).map((sym) => refreshMarket(sym))
      );
    }
  } else {
    // Hydrate 2 secondary markets per tick so all 24 markets stay warm without burst rate limits
    const idxA = (pollCycle * 2) % SECONDARY_MARKETS.length;
    const idxB = (pollCycle * 2 + 1) % SECONDARY_MARKETS.length;
    await Promise.all([
      refreshIfStale(SECONDARY_MARKETS[idxA]),
      refreshIfStale(SECONDARY_MARKETS[idxB]),
    ]);
  }
}

const app = express();
app.use(cors());
app.use(express.json());
app.use(
  requireWriteAuth({
    // Map each signed-in Privy user to the engine account of the wallet they act with.
    onBound: (userId, wallet) => accountStore.linkPrivyWallet(wallet.address, userId, wallet.kind),
  })
);

app.get("/api/health", (_req, res) => {
  const sol = books.get("SOL");
  res.json({
    ok: true,
    markets: SUPPORTED_MARKETS,
    venues: Object.fromEntries(
      ALL_VENUES.map((v) => [v, sol?.venues[v]?.healthy ?? false])
    ),
    solana: solanaVault.status,
    authMode: resolveAuthMode(),
    privy: (() => {
      const c = readPrivyConfig();
      return {
        configured: Boolean(c.appId),
        serverWalletLookup: Boolean(c.appId && c.appSecret),
        pinnedVerificationKey: Boolean(c.verificationKey),
      };
    })(),
    execution: (() => {
      const p = resolveExecutionPolicy();
      return { mode: p.mode, liveVenues: p.liveVenues, maxLiveNotionalUsd: p.maxLiveNotionalUsd, liveBlockedReason: p.liveBlockedReason };
    })(),
    updatedAt: Date.now(),
  });
});

app.get("/api/markets", (_req, res) => {
  const items = SUPPORTED_MARKETS.map((symbol) => {
    const b = books.get(symbol);
    const meta = TOKEN_MAP[symbol];
    const activeVenues = ALL_VENUES.filter((v) => b?.venues[v]?.healthy);
    return {
      symbol,
      name: meta.name,
      category: meta.category,
      accentColor: meta.accentColor,
      iconUrl: meta.iconUrl,
      maxLeverage: meta.maxLeverage,
      midPrice: b?.midPrice ?? 0,
      spreadBps: b?.spreadBps ?? 0,
      arbEdgeBps: b?.arbEdgeBps ?? 0,
      phoenixHealthy: b?.venues.phoenix.healthy ?? false,
      pacificaHealthy: b?.venues.pacifica.healthy ?? false,
      backpackHealthy: b?.venues.backpack.healthy ?? false,
      imperialHealthy: b?.venues.imperial.healthy ?? false,
      venueHealth: Object.fromEntries(
        ALL_VENUES.map((v) => [v, b?.venues[v]?.healthy ?? false])
      ),
      activeVenueCount: activeVenues.length,
      updatedAt: b?.updatedAt ?? 0,
    };
  });
  res.json({ markets: items, updatedAt: Date.now() });
});

app.get("/api/tokens", async (_req, res) => {
  const funding = await fetchFundingArbScanner().catch(() => []);
  const fundingMap = new Map(funding.map((f) => [f.symbol.toUpperCase(), f]));
  const tokens = TOKEN_REGISTRY.map((meta) => {
    const b = books.get(meta.symbol);
    const f = fundingMap.get(meta.symbol);
    const midPrice =
      b?.midPrice && b.midPrice > 0
        ? b.midPrice
        : f?.phoenixMark || f?.pacificaMark || 0;
    return {
      ...meta,
      midPrice,
      spreadBps: b?.spreadBps ?? 0,
      fundingSpreadAprPct: f?.spreadAprPct ?? 0,
      bestLongVenue: f?.longVenue ?? "phoenix",
      bestShortVenue: f?.shortVenue ?? "pacifica",
      volume24hUsd: f?.pacificaVolume24hUsd ?? 0,
      activeVenues: ALL_VENUES.filter((v) => b?.venues[v]?.healthy),
    };
  });
  res.json({ tokens, count: tokens.length, updatedAt: Date.now() });
});

app.get("/api/chain", async (_req, res) => {
  const onChainAccount = await solanaVault.readMarginAccount();
  res.json({
    status: solanaVault.status,
    onChainAccount,
  });
});

app.get("/api/funding", async (_req, res) => {
  try {
    const opportunities = await fetchFundingArbScanner();
    res.json({ opportunities, updatedAt: Date.now() });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to fetch funding rates",
    });
  }
});

app.get("/api/klines", async (req, res) => {
  const symbol = ((req.query.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const intervalRaw = ((req.query.interval as string) || "5m") as KlineInterval;
  const interval: KlineInterval = ["1m", "5m", "15m", "1h"].includes(intervalRaw)
    ? intervalRaw
    : "5m";
  if (!SUPPORTED_MARKETS.includes(symbol)) {
    return res.status(400).json({ error: `Unsupported symbol ${symbol}` });
  }
  const { candles, sources } = await fetchCompositeKlines(symbol, interval, 120);
  res.json({ symbol, interval, candles, sources });
});

app.get("/api/vault/config", async (_req, res) => {
  const config = await solanaVault.readVaultConfig();
  res.json({
    programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
    vaultPda: solanaVault.status.vaultPda,
    cluster: solanaVault.status.cluster,
    deployed: solanaVault.status.ready,
    initError: solanaVault.status.initError,
    config,
  });
});

app.get("/api/book", async (req, res) => {
  const symbol = ((req.query.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  if (!SUPPORTED_MARKETS.includes(symbol)) {
    return res.status(400).json({ error: `Unsupported symbol ${symbol}` });
  }
  let book = books.get(symbol);
  if (!book) {
    await refreshMarket(symbol);
    book = books.get(symbol);
  }
  if (!book) {
    return res.status(503).json({ error: "Orderbook warming up" });
  }
  res.json(book);
});

app.get("/api/quote", (req, res) => {
  const symbol = ((req.query.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const side = ((req.query.side as string) || "buy").toLowerCase() as Side;
  const size = Number(req.query.size ?? 0);
  const venuesParam = req.query.venues as string | undefined;
  const allowedVenues = venuesParam
    ? (venuesParam.split(",") as VenueId[]).filter((v) => ALL_VENUES.includes(v))
    : ALL_VENUES;

  if (!SUPPORTED_MARKETS.includes(symbol) || !["buy", "sell"].includes(side) || !(size > 0)) {
    return res.status(400).json({ error: "Invalid quote parameters" });
  }
  const book = books.get(symbol);
  if (!book) {
    return res.status(503).json({ error: "Orderbook warming up" });
  }
  const { route, excluded } = cappedRoute(book, side, size, allowedVenues);
  if (!route) {
    return res.status(409).json({ error: "Every selected venue is at its exposure cap", cappedVenues: excluded });
  }
  res.json({ ...route, cappedVenues: excluded });
});

app.get("/api/account", (req, res) => {
  res.json(getAccountSnapshot(req.query.owner));
});

app.post("/api/deposit", paperOnly, async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const amount = Number(req.body?.amountUsd ?? 0);
  if (!(amount > 0)) return res.status(400).json({ error: "Invalid amountUsd" });

  ledger.collateralUsd += amount;
  ledger.recentReceipts.unshift({
    id: `dep-${Date.now()}`,
    timestamp: Date.now(),
    type: "deposit",
    summary: `Deposited $${amount.toLocaleString()} paper USDC`,
    legs: [],
  });
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json(getAccountSnapshot(owner));
});

app.post("/api/withdraw", paperOnly, async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const amount = Number(req.body?.amountUsd ?? 0);
  if (!(amount > 0)) return res.status(400).json({ error: "Invalid amountUsd" });
  const snap = getAccountSnapshot(owner);
  if (amount > snap.margin.freeCollateralUsd) {
    return res.status(400).json({
      error: `Insufficient free margin (max $${snap.margin.freeCollateralUsd.toFixed(2)})`,
    });
  }

  ledger.collateralUsd -= amount;
  ledger.recentReceipts.unshift({
    id: `wd-${Date.now()}`,
    timestamp: Date.now(),
    type: "withdraw",
    summary: `Withdrew $${amount.toLocaleString()} paper USDC after unified margin check`,
    legs: [],
  });
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json(getAccountSnapshot(owner));
});

const handleExecute = async (req: express.Request, res: express.Response) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const symbol = ((req.body?.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const side = ((req.body?.side as string) || "buy").toLowerCase() as Side;
  const size = Number(req.body?.size ?? 0);
  const venues = routableVenues(
    resolveExecutionPolicy(),
    ((req.body?.venues as VenueId[] | undefined) ?? ALL_VENUES).filter((v) => ALL_VENUES.includes(v))
  );
  if (venues.length === 0) {
    return res.status(400).json({ error: "None of the selected venues can execute in the current mode" });
  }

  let book = books.get(symbol);
  if (!book && SUPPORTED_MARKETS.includes(symbol)) {
    await refreshMarket(symbol);
    book = books.get(symbol);
  }
  if (!book || !(size > 0)) {
    return res.status(400).json({ error: "Invalid order or book unavailable" });
  }

  const capped = cappedRoute(book, side, size, venues);
  if (!capped.route) {
    return res.status(409).json({
      error: `Venue exposure caps reached (${capped.excluded.join(", ")}). Try a smaller size.`,
    });
  }
  const route = capped.route;
  if (route.filledSize <= 0) {
    return res.status(400).json({ error: "Insufficient liquidity to fill order" });
  }

  const prevCollateral = ledger.collateralUsd;
  const prevRealized = ledger.realizedPnlUsd;
  const prevPositions = structuredClone(ledger.positions);

  const dir = side === "buy" ? 1 : -1;
  const fills = route.legs.map((leg) =>
    applyFillToPosition(ledger, symbol, leg.venue, dir * leg.size, leg.avgRawPrice, leg.feeUsd)
  );

  const postMargin = primeMargin(ledger, getMarks());
  if (postMargin.freeCollateralUsd < 0) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(400).json({
      error: `Insufficient unified margin (short by $${Math.abs(postMargin.freeCollateralUsd).toFixed(2)})`,
    });
  }

  const { outcome, mode } = await sendLegs(
    symbol,
    route.legs.map((leg) => ({ leg, side })),
    book.midPrice
  );
  if (!outcome.ok) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(502).json({ error: outcome.error ?? "Execution failed", legRisk: outcome.legRisk });
  }

  const hasPhoenix = route.legs.some((l) => l.venue === "phoenix");
  const pacLeg = route.legs.find((l) => l.venue === "pacifica");
  const pacFill = outcome.legs.find((l) => l.venue === "pacifica");
  if (pacLeg) ledger.pacificaNonce += 1;
  const solanaTx = await attestOnChain(owner, symbol, fills, mode);
  const savings = savingsReceipt(route);

  const receipt: ExecutionReceipt = {
    id: `ord-${Date.now()}`,
    timestamp: Date.now(),
    type: "sor-trade",
    symbol,
    summary: `${side.toUpperCase()} ${route.filledSize.toFixed(2)} ${symbol} @ $${route.avgEffectivePrice.toFixed(2)} via ${route.legs.map((l) => `${l.venue} ${l.sharePct.toFixed(0)}%`).join(" + ")}${savingsSummary(savings)}`,
    legs: route.legs,
    savings,
    solanaTx,
    phoenixCpiInstruction: hasPhoenix
      ? {
          programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
          discriminator: "global:execute_phoenix_order",
          pdaAuthoritySeed: "phoenix_authority",
          hawkeyeMarginVerified: true,
        }
      : undefined,
    pacificaAttestation: pacLeg
      ? {
          nonce: ledger.pacificaNonce,
          agentSigned: true,
          network: pacificaNetwork(),
          liveMode: pacFill?.mode,
          orderId: pacFill?.orderId,
        }
      : undefined,
    executionMode: mode,
    venueFills: venueFillsOf(outcome),
  };

  ledger.recentReceipts.unshift(receipt);
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json({ receipt, route, account: getAccountSnapshot(owner) });
};

app.post("/api/execute", handleExecute);
app.post("/api/trade", handleExecute);

app.post("/api/hedge", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const symbol = ((req.body?.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const size = Number(req.body?.size ?? 100);
  const reqLong = req.body?.longVenue as VenueId | undefined;
  const reqShort = req.body?.shortVenue as VenueId | undefined;
  const longVenue: VenueId =
    reqLong && ALL_VENUES.includes(reqLong) ? reqLong : "phoenix";
  const shortVenue: VenueId =
    reqShort && ALL_VENUES.includes(reqShort) && reqShort !== longVenue
      ? reqShort
      : longVenue === "phoenix"
        ? "pacifica"
        : "phoenix";

  let book = books.get(symbol);
  if (!book) {
    await refreshMarket(symbol);
    book = books.get(symbol);
  }
  if (!book || !(size > 0)) {
    return res.status(400).json({ error: "Invalid hedge request or book unavailable" });
  }

  const hedgePolicy = resolveExecutionPolicy();
  if (routableVenues(hedgePolicy, [longVenue, shortVenue]).length < 2) {
    return res.status(400).json({
      error: `Live mode can only hedge across ${hedgePolicy.liveVenues.join(" + ") || "no venues"}`,
    });
  }
  const longRoute = computeSmartRoute(book, "buy", size, [longVenue]);
  const shortRoute = computeSmartRoute(book, "sell", size, [shortVenue]);
  if (longRoute.legs.length === 0 || shortRoute.legs.length === 0) {
    return res.status(400).json({ error: "Insufficient depth on one of the venues" });
  }

  const prevCollateral = ledger.collateralUsd;
  const prevRealized = ledger.realizedPnlUsd;
  const prevPositions = structuredClone(ledger.positions);

  const lLeg = longRoute.legs[0];
  const sLeg = shortRoute.legs[0];
  const hedgeBreaches = capBreaches(
    [lLeg, sLeg],
    openNotionalByVenue(accountStore.getAllLedgers(), getMarks()),
    resolveVenueCaps()
  );
  if (hedgeBreaches.length > 0) {
    return res.status(409).json({
      error: `Exposure cap reached on ${hedgeBreaches.map((b) => `${b.venue} ($${b.headroomUsd.toFixed(0)} left)`).join(", ")}`,
    });
  }
  const fills = [
    applyFillToPosition(ledger, symbol, lLeg.venue, lLeg.size, lLeg.avgRawPrice, lLeg.feeUsd),
    applyFillToPosition(ledger, symbol, sLeg.venue, -sLeg.size, sLeg.avgRawPrice, sLeg.feeUsd),
  ];

  const postMargin = primeMargin(ledger, getMarks());
  if (postMargin.freeCollateralUsd < 0) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(400).json({ error: "Insufficient unified margin for hedge" });
  }

  const { outcome, mode } = await sendLegs(
    symbol,
    [
      { leg: lLeg, side: "buy" },
      { leg: sLeg, side: "sell" },
    ],
    book.midPrice
  );
  if (!outcome.ok) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(502).json({ error: outcome.error ?? "Hedge failed", legRisk: outcome.legRisk });
  }

  const pacLeg = lLeg.venue === "pacifica" ? lLeg : sLeg.venue === "pacifica" ? sLeg : undefined;
  const pacDir = lLeg.venue === "pacifica" ? 1 : -1;
  const pacFill = outcome.legs.find((l) => l.venue === "pacifica");
  if (pacLeg) ledger.pacificaNonce += 1;
  const solanaTx = await attestOnChain(owner, symbol, fills, mode);

  const receipt: ExecutionReceipt = {
    id: `hdg-${Date.now()}`,
    timestamp: Date.now(),
    type: "cross-venue-hedge",
    symbol,
    summary: `Delta-Neutral Hedge: LONG ${lLeg.size.toFixed(2)} ${symbol} (${lLeg.venue} @ $${lLeg.avgRawPrice.toFixed(2)}) + SHORT ${sLeg.size.toFixed(2)} ${symbol} (${sLeg.venue} @ $${sLeg.avgRawPrice.toFixed(2)}) — Saved $${postMargin.capitalSavedUsd.toFixed(0)} margin`,
    legs: [lLeg, sLeg],
    solanaTx,
    phoenixCpiInstruction: {
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      discriminator: "global:execute_phoenix_order",
      pdaAuthoritySeed: "phoenix_authority",
      hawkeyeMarginVerified: true,
    },
    pacificaAttestation: pacLeg
      ? {
          nonce: ledger.pacificaNonce,
          agentSigned: true,
          network: pacificaNetwork(),
          liveMode: pacFill?.mode,
          orderId: pacFill?.orderId,
        }
      : undefined,
    executionMode: mode,
    venueFills: venueFillsOf(outcome),
  };

  ledger.recentReceipts.unshift(receipt);
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json({ receipt, account: getAccountSnapshot(owner) });
});

/**
 * 1-Click Auto-Neutralize Delta: hedges any directional exposure across Phoenix & Pacifica
 * on the offsetting venue to bring Net Delta to 0 and unlock up to 92.5% margin.
 */
app.post("/api/rebalance", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const legs: RouteLeg[] = [];
  let lastSolanaTx = undefined;
  const hedgedSymbols: string[] = [];

  for (const sym of SUPPORTED_MARKETS) {
    const pos = ledger.positions[sym];
    if (!pos) continue;
    const net = netVenueBase(pos);
    if (Math.abs(net) < 1e-6) continue;

    let book = books.get(sym);
    if (!book) {
      await refreshMarket(sym);
      book = books.get(sym);
    }
    if (!book) continue;

    // Pick healthy venue with lowest existing exposure to maximize cross-venue netting
    const sortedVenues = routableVenues(resolveExecutionPolicy(), [...ALL_VENUES])
      .filter((v) => book!.venues[v]?.healthy)
      .sort(
        (a, b) => Math.abs(getVenueLeg(pos, a).base) - Math.abs(getVenueLeg(pos, b).base)
      );
    const hedgeVenue: VenueId = sortedVenues[0] ?? "pacifica";
    const hedgeSide: Side = net > 0 ? "sell" : "buy";
    const route = computeSmartRoute(book, hedgeSide, Math.abs(net), [hedgeVenue]);
    const leg = route.legs[0];
    if (!leg) continue;
    const sent = await sendLegs(sym, [{ leg, side: hedgeSide }], book.midPrice);
    if (!sent.outcome.ok) continue;

    const fill = applyFillToPosition(
      ledger,
      sym,
      hedgeVenue,
      hedgeSide === "buy" ? leg.size : -leg.size,
      leg.avgRawPrice,
      leg.feeUsd
    );
    legs.push(leg);
    hedgedSymbols.push(sym);

    if (hedgeVenue === "pacifica") {
      ledger.pacificaNonce += 1;
    }
    lastSolanaTx = (await attestOnChain(owner, sym, [fill], sent.mode)) ?? lastSolanaTx;
  }

  if (legs.length === 0) {
    return res.status(400).json({ error: "Portfolio is already delta-neutral" });
  }

  const snap = getAccountSnapshot(owner);
  const receipt: ExecutionReceipt = {
    id: `reb-${Date.now()}`,
    timestamp: Date.now(),
    type: "cross-venue-hedge",
    summary: `Auto-Neutralized ${hedgedSymbols.join(", ")} delta → Net $0 · Saved $${snap.margin.capitalSavedUsd.toFixed(0)} margin (${snap.margin.capitalSavedPct.toFixed(1)}%)`,
    legs,
    solanaTx: lastSolanaTx,
  };
  ledger.recentReceipts.unshift(receipt);
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json({ receipt, account: getAccountSnapshot(owner) });
});

app.post("/api/close", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const symbol = ((req.body?.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  if (!SUPPORTED_MARKETS.includes(symbol)) {
    return res.status(400).json({ error: `Unsupported symbol ${symbol}` });
  }
  const pos = ledger.positions[symbol];
  let book = books.get(symbol);
  if (!book) {
    await refreshMarket(symbol);
    book = books.get(symbol);
  }
  const hasAny =
    pos &&
    ALL_VENUES.some((v) => Math.abs(getVenueLeg(pos, v).base) > 1e-9);
  if (!book || !pos || !hasAny) {
    return res.status(400).json({ error: `No open ${symbol} position to close` });
  }

  const legs: RouteLeg[] = [];
  const fills: AttestableFill[] = [];
  let pacDelta = 0;

  // Send every closing leg through the execution policy before touching the ledger.
  const closePlans = ALL_VENUES.map((venue) => {
    const { base } = getVenueLeg(pos, venue);
    if (Math.abs(base) <= 1e-9) return null;
    const closeSide: Side = base > 0 ? "sell" : "buy";
    const leg = computeSmartRoute(book!, closeSide, Math.abs(base), [venue]).legs[0];
    return leg ? { leg, side: closeSide } : null;
  }).filter((x): x is { leg: RouteLeg; side: Side } => x !== null);
  const closeSent = await sendLegs(symbol, closePlans, book.midPrice);
  if (!closeSent.outcome.ok) {
    return res.status(502).json({ error: closeSent.outcome.error ?? "Close failed", legRisk: closeSent.outcome.legRisk });
  }

  for (const venue of ALL_VENUES) {
    const { base } = getVenueLeg(pos, venue);
    if (Math.abs(base) <= 1e-9) continue;
    const closeSide: Side = base > 0 ? "sell" : "buy";
    const route = computeSmartRoute(book, closeSide, Math.abs(base), [venue]);
    const leg = route.legs[0];
    const px = leg?.avgRawPrice ?? book.midPrice;
    const fee =
      leg?.feeUsd ??
      (Math.abs(base) * px * VENUE_TAKER_FEE_BPS[venue]) / 10_000;
    fills.push(applyFillToPosition(ledger, symbol, venue, -base, px, fee));
    if (leg) legs.push(leg);
    if (venue === "pacifica") pacDelta = -base;
  }

  if (Math.abs(pacDelta) > 1e-9) ledger.pacificaNonce += 1;
  const solanaTx = await attestOnChain(owner, symbol, fills, closeSent.mode);

  const receipt: ExecutionReceipt = {
    id: `cls-${Date.now()}`,
    timestamp: Date.now(),
    type: "sor-trade",
    symbol,
    summary: `Closed ${symbol} cross-venue position @ ~$${book.midPrice.toFixed(2)}`,
    legs,
    solanaTx,
  };
  ledger.recentReceipts.unshift(receipt);
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json({ receipt, account: getAccountSnapshot(owner) });
});

app.post("/api/stress-test", (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const shockPct = Math.max(-50, Math.min(50, Number(req.body?.shockPct ?? 15)));
  const mult = 1 + shockPct / 100;
  const baseMarks = getMarks();
  const shockedMarks: Partial<Record<MarketSymbol, number>> = {};
  for (const sym of SUPPORTED_MARKETS) {
    if (baseMarks[sym]) shockedMarks[sym] = baseMarks[sym]! * mult;
  }

  const unifiedAfter = primeMargin(ledger, shockedMarks);

  const halfCollateral = ledger.collateralUsd / 2;
  let phxPnl = 0;
  let pacPnl = 0;
  let phxNotional = 0;
  let pacNotional = 0;
  for (const sym of SUPPORTED_MARKETS) {
    const p = ledger.positions[sym];
    if (!p) continue;
    const mark = shockedMarks[sym] ?? p.markPrice;
    if (Math.abs(p.phoenixBase) > 1e-9) {
      phxPnl += p.phoenixBase * (mark - p.phoenixEntry);
      phxNotional += Math.abs(p.phoenixBase) * mark;
    }
    if (Math.abs(p.pacificaBase) > 1e-9) {
      pacPnl += p.pacificaBase * (mark - p.pacificaEntry);
      pacNotional += Math.abs(p.pacificaBase) * mark;
    }
  }
  const phxEquity = halfCollateral + phxPnl;
  const pacEquity = halfCollateral + pacPnl;
  const phxMm = phxNotional * 0.05;
  const pacMm = pacNotional * 0.05;
  const phxLiquidated = phxNotional > 0 && phxEquity < phxMm;
  const pacLiquidated = pacNotional > 0 && pacEquity < pacMm;

  res.json({
    shockPct,
    unified: {
      equityUsd: unifiedAfter.equityUsd,
      maintenanceMarginUsd: unifiedAfter.unifiedMaintenanceMarginUsd,
      freeCollateralUsd: unifiedAfter.freeCollateralUsd,
      liquidated: unifiedAfter.isLiquidatable,
    },
    isolated: {
      phoenixEquityUsd: phxEquity,
      phoenixMmUsd: phxMm,
      phoenixLiquidated: phxLiquidated,
      pacificaEquityUsd: pacEquity,
      pacificaMmUsd: pacMm,
      pacificaLiquidated: pacLiquidated,
      anyLiquidated: phxLiquidated || pacLiquidated,
    },
  });
});

app.post("/api/reset", paperOnly, (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  accountStore.reset(owner, 10_000);
  res.json(getAccountSnapshot(owner));
});

// ---------------------------------------------------------------------------
// Institutional Prime Broker Risk, Omnibus Treasury, Leg-Risk, Auth & Vault Tx
// ---------------------------------------------------------------------------

app.get("/api/auth/session", async (req, res) => {
  const session = await verifyPrivyAuthHeader(req.headers.authorization);
  res.json({ ...session, authMode: resolveAuthMode() });
});

/**
 * Onboarding handshake: verifies the caller's Privy access token, resolves their linked
 * Solana wallets (identity token or Privy API) and returns the engine account for each.
 * The embedded wallet is listed first and is the default trading account.
 */
app.get("/api/me", async (req, res) => {
  const session = await verifyPrivyAuthHeader(req.headers.authorization);
  const authMode = resolveAuthMode();
  if (!session.authenticated || !session.userId) {
    return res.status(401).json({ error: "Not signed in", detail: session.error, authMode, privyConfigured: session.privyConfigured });
  }
  try {
    const identity = await resolvePrivyIdentity(session.userId, {
      identityToken: identityTokenOf(req),
      fresh: req.query.fresh === "1",
    });
    const marks = getMarks();
    const wallets = (identity?.wallets ?? []).map((w) => {
      const exists = accountStore.has(w.address);
      // Record the mapping for accounts that already exist (e.g. created as a guest earlier).
      if (exists) accountStore.linkPrivyWallet(w.address, session.userId!, w.kind);
      const ledger = exists ? accountStore.getOrCreate(w.address) : null;
      return {
        ...w,
        marginPda: safeMarginPdaForOwner(w.address),
        hasAccount: exists,
        equityUsd: ledger
          ? computeMarginSummary(getEffectiveCollateralUsd(ledger, marks), ledger.realizedPnlUsd, ledger.positions, marks).equityUsd
          : null,
      };
    });
    res.json({
      userId: session.userId,
      email: identity?.email ?? null,
      authMode,
      walletSource: identity?.source ?? null,
      walletsVerified: Boolean(identity),
      wallets,
      primaryWallet: wallets[0]?.address ?? null,
    });
  } catch (err) {
    res.status(503).json({
      error: "Could not load your Privy profile",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
});

/** SOL (fees) and USDC (collateral) balances of a wallet, for the funding/deposit flow. */
app.get("/api/wallet/balances", async (req, res) => {
  const owner = typeof req.query.owner === "string" ? req.query.owner.trim() : "";
  try {
    res.json(await readWalletBalances(solanaVault.connection, owner));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Read-mostly JSON-RPC relay so the browser (Privy embedded wallet UI, @solana/kit) can use
 * the engine's RPC without exposing the Helius key. Only allow-listed methods pass.
 */
app.post("/api/solana-rpc", createSolanaRpcRelay(() => process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com"));

app.get("/api/prime/credit", (req, res) => {
  const owner = resolveOwner(req.query.owner);
  const ledger = accountStore.getOrCreate(owner);
  ensureCreditFields(ledger);
  const marks = getMarks();
  const snapshot = getAccountSnapshot(owner);
  const credit = primeCredit(ledger, marks);
  res.json({ owner, credit, account: snapshot });
});

app.post("/api/prime/collateral", paperOnly, (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const asset = req.body?.asset as CollateralAsset;
  const action = req.body?.action === "withdraw" ? "withdraw" : "deposit";
  const amount = Number(req.body?.amount ?? 0);

  if (!COLLATERAL_ASSETS.includes(asset)) {
    return res.status(400).json({ error: `Unsupported collateral asset: ${String(asset)}` });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: "amount must be > 0" });
  }

  const ledger = accountStore.getOrCreate(owner);
  ensureCreditFields(ledger);
  const marks = getMarks();

  if (action === "deposit") {
    if (asset === "USDC") {
      ledger.collateralUsd = Number((ledger.collateralUsd + amount).toFixed(2));
    } else {
      ledger.collateralBalances![asset] = Number(
        ((ledger.collateralBalances![asset] ?? 0) + amount).toFixed(6)
      );
    }
  } else {
    const currentAmt = asset === "USDC" ? ledger.collateralUsd : (ledger.collateralBalances![asset] ?? 0);
    if (amount > currentAmt) {
      return res.status(400).json({ error: `Insufficient ${asset} balance (${currentAmt})` });
    }
    const withdrawUsd = amount * resolveCollateralPrice(asset, marks);
    const snap = getAccountSnapshot(owner);
    if (withdrawUsd > snap.margin.freeCollateralUsd) {
      return res.status(400).json({
        error: `Withdrawal exceeds free margin ($${snap.margin.freeCollateralUsd.toFixed(2)})`,
      });
    }
    if (asset === "USDC") {
      ledger.collateralUsd = Number((ledger.collateralUsd - amount).toFixed(2));
    } else {
      ledger.collateralBalances![asset] = Number((currentAmt - amount).toFixed(6));
    }
  }

  ensureCreditFields(ledger);
  accountStore.save();
  const snapshot = getAccountSnapshot(owner);
  const credit = primeCredit(ledger, marks);
  res.json({ ok: true, owner, asset, action, amount, credit, account: snapshot });
});

app.post("/api/prime/borrow", (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const amountUsd = Number(req.body?.amountUsd ?? 0);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    return res.status(400).json({ error: "amountUsd must be > 0" });
  }

  const ledger = accountStore.getOrCreate(owner);
  ensureCreditFields(ledger);
  const marks = getMarks();
  const snapBefore = getAccountSnapshot(owner);
  const creditBefore = primeCredit(ledger, marks);

  if (amountUsd > creditBefore.availableCreditUsd) {
    return res.status(400).json({
      error: `Exceeds available Prime Credit ($${creditBefore.availableCreditUsd.toFixed(2)})`,
    });
  }

  ledger.borrowedUsdc = Number((ledger.borrowedUsdc! + amountUsd).toFixed(2));
  ledger.collateralUsd = Number((ledger.collateralUsd + amountUsd).toFixed(2));
  ensureCreditFields(ledger);
  accountStore.save();

  const snapshot = getAccountSnapshot(owner);
  const credit = primeCredit(ledger, marks);
  res.json({ ok: true, owner, borrowedAmountUsd: amountUsd, credit, account: snapshot });
});

app.post("/api/prime/repay", (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const requestedUsd = Number(req.body?.amountUsd ?? 0);
  if (!Number.isFinite(requestedUsd) || requestedUsd <= 0) {
    return res.status(400).json({ error: "amountUsd must be > 0" });
  }

  const ledger = accountStore.getOrCreate(owner);
  ensureCreditFields(ledger);
  const repayUsd = Math.min(requestedUsd, ledger.borrowedUsdc!);
  if (repayUsd <= 0) {
    return res.status(400).json({ error: "No active Prime Credit debt to repay" });
  }
  if (repayUsd > ledger.collateralUsd) {
    return res.status(400).json({
      error: `Not enough USDC cash to repay ($${ledger.collateralUsd.toFixed(2)})`,
    });
  }

  ledger.borrowedUsdc = Number((ledger.borrowedUsdc! - repayUsd).toFixed(2));
  ledger.collateralUsd = Number(Math.max(0, ledger.collateralUsd - repayUsd).toFixed(2));
  ensureCreditFields(ledger);
  accountStore.save();

  const marks = getMarks();
  const snapshot = getAccountSnapshot(owner);
  const credit = primeCredit(ledger, marks);
  res.json({ ok: true, owner, repaidAmountUsd: repayUsd, credit, account: snapshot });
});

app.get("/api/prime/treasury", (_req, res) => {
  res.json(riskEngine.getTreasurySnapshot(accountStore.getAllLedgers(), getMarks()));
});

app.post("/api/prime/rebalance-treasury", paperOnly, (_req, res) => {
  const result = riskEngine.rebalanceTreasury(accountStore.getAllLedgers(), getMarks());
  res.json(result);
});

app.get("/api/prime/risk", (_req, res) => {
  res.json(riskEngine.getRiskSnapshot(accountStore.getAllLedgers(), getMarks()));
});

app.post("/api/prime/liquidate", paperOnly, (req, res) => {
  const owner = typeof req.body?.owner === "string" ? req.body.owner : undefined;
  const shockPct = Number(req.body?.shockPct ?? 0);
  const marks = getMarks();
  if (shockPct !== 0) {
    const mult = Math.max(0.05, 1 + shockPct / 100);
    for (const sym of Object.keys(marks) as MarketSymbol[]) {
      marks[sym] = (marks[sym] ?? 0) * mult;
    }
  }
  const targets = owner
    ? [accountStore.getOrCreate(resolveOwner(owner))]
    : accountStore.getAllLedgers();
  const events = riskEngine.sweepAndLiquidate(
    targets,
    marks,
    () => accountStore.save(),
    shockPct !== 0 ? "manual_shock_test" : "auto_keeper"
  );
  res.json({
    liquidatedCount: events.length,
    events,
    risk: riskEngine.getRiskSnapshot(accountStore.getAllLedgers(), getMarks()),
  });
});

app.post("/api/prime/test-leg-risk", paperOnly, async (req, res) => {
  const symbol = ((req.body?.symbol as string)?.toUpperCase() || "SOL") as MarketSymbol;
  const book = books.get(symbol);
  const mid = book?.midPrice ?? 100;
  const size = Number(req.body?.size ?? 10);
  const maxSlippageBps = Number(req.body?.maxSlippageBps ?? 50);
  const simulateFailureVenue = (req.body?.simulateFailureVenue as VenueId | undefined) ?? "pacifica";

  const outcome = await executeProtectedLegs({
    mode: "paper",
    symbol,
    midPrice: mid,
    maxSlippageBps,
    autoUnwind: true,
    simulateFailureVenue,
    legs: [
      {
        side: "buy",
        leg: {
          venue: "phoenix",
          side: "buy",
          size,
          notionalUsd: size * mid,
          avgRawPrice: mid * 1.0002,
          avgEffectivePrice: mid * 1.0004,
          feeBps: 2,
          feeUsd: size * mid * 0.0002,
          sharePct: 50,
          executionPath: "solana-pinocchio-cpi",
        },
      },
      {
        side: "sell",
        leg: {
          venue: "pacifica",
          side: "sell",
          size,
          notionalUsd: size * mid,
          avgRawPrice: mid * 0.9998,
          avgEffectivePrice: mid * 0.9994,
          feeBps: 4,
          feeUsd: size * mid * 0.0004,
          sharePct: 50,
          executionPath: "pacifica-agent-key-omnibus",
        },
      },
    ],
  });

  riskEngine.recordLegRiskResult({
    circuitBreakerTripped: outcome.legRisk.circuitBreakerTripped,
    unwindTriggered: outcome.legRisk.unwindTriggered,
    savedNotionalUsd: outcome.legRisk.unwindTriggered ? size * mid : 0,
  });

  res.json({
    ...outcome,
    risk: riskEngine.getRiskSnapshot(accountStore.getAllLedgers(), getMarks()),
  });
});

app.post("/api/vault/build-tx", async (req, res) => {
  try {
    const owner = resolveOwner(req.body?.owner);
    const action = req.body?.action === "withdraw" ? "withdraw" : "deposit";
    const amountUsd = Number(req.body?.amountUsd ?? 100);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      return res.status(400).json({ error: "amountUsd must be > 0" });
    }
    const built = await buildVaultCollateralTx({
      connection: solanaVault.connection,
      ownerAddress: owner,
      action,
      amountUsd,
    });
    res.json(built);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * Broadcasts a wallet-signed prime-vault deposit/withdraw transaction (built by
 * /api/vault/build-tx and signed in the browser), waits for confirmation and
 * credits/debits the owner's Prime ledger exactly once per signature.
 */
app.post("/api/vault/submit-tx", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const raw = typeof req.body?.signedTxBase64 === "string" ? req.body.signedTxBase64 : "";
  let tx: Transaction;
  try {
    tx = Transaction.from(Buffer.from(raw, "base64"));
  } catch {
    return res.status(400).json({ error: "signedTxBase64 is not a valid serialized transaction" });
  }
  const decoded = decodeVaultCollateralTx(tx);
  if (!decoded) {
    return res.status(400).json({ error: "Transaction has no prime-vault deposit/withdraw instruction" });
  }
  if (decoded.owner !== owner || tx.feePayer?.toBase58() !== owner) {
    return res.status(403).json({ error: "Transaction owner/fee payer does not match owner" });
  }
  if (!tx.verifySignatures()) {
    return res.status(400).json({ error: "Transaction is not fully signed" });
  }

  try {
    const conn = solanaVault.connection;
    const signature = await conn.sendRawTransaction(tx.serialize(), {
      preflightCommitment: "confirmed",
    });
    const lastValidBlockHeight =
      Number(req.body?.lastValidBlockHeight ?? 0) || (await conn.getBlockHeight()) + 150;
    const conf = await conn.confirmTransaction(
      { signature, blockhash: tx.recentBlockhash!, lastValidBlockHeight },
      "confirmed"
    );
    if (conf.value.err) {
      return res
        .status(400)
        .json({ error: "Transaction failed on-chain", signature, detail: conf.value.err });
    }

    const ledger = accountStore.getOrCreate(owner);
    ledger.processedVaultTxs = ledger.processedVaultTxs ?? [];
    if (!ledger.processedVaultTxs.includes(signature)) {
      ledger.processedVaultTxs.unshift(signature);
      ledger.processedVaultTxs = ledger.processedVaultTxs.slice(0, 200);
      const sign = decoded.action === "deposit" ? 1 : -1;
      ledger.collateralUsd = Math.max(0, ledger.collateralUsd + sign * decoded.amountUsd);
      const slot = (await conn.getSignatureStatus(signature)).value?.slot ?? 0;
      ledger.recentReceipts.unshift({
        id: `vault-${signature.slice(0, 12)}`,
        timestamp: Date.now(),
        type: decoded.action,
        summary: `Wallet-signed ${decoded.action} of $${decoded.amountUsd.toLocaleString()} USDC confirmed on-chain`,
        legs: [],
        solanaTx: {
          signature,
          slot,
          explorerUrl: explorerTxUrl(signature),
          programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
          pda: safeMarginPdaForOwner(owner),
          cluster: solanaVault.status.cluster,
        },
      });
      ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
      accountStore.save();
    }
    res.json({ signature, explorerUrl: explorerTxUrl(signature), account: getAccountSnapshot(owner) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ---------------------------------------------------------------------------
// Proof-of-Solvency: Merkle commitment of user equities vs. vault + omnibus assets
// ---------------------------------------------------------------------------

function userNetEquityUsd(ledger: StoredUserLedger, marks: Partial<Record<MarketSymbol, number>>): number {
  ensureCreditFields(ledger);
  // Cash USDC + unrealized PnL - Prime Credit debt. Non-USDC collateral is held in kind and owed
  // back in kind, so it is not part of the USDC liability.
  const margin = computeMarginSummary(
    ledger.collateralUsd - (ledger.borrowedUsdc ?? 0),
    ledger.realizedPnlUsd,
    ledger.positions,
    marks
  );
  return Math.max(0, margin.equityUsd);
}

async function runSolvencyEpoch() {
  const marks = getMarks();
  const ledgers = accountStore.getAllLedgers();
  const users = ledgers.map((l) => ({ owner: l.owner, equityUsd: userNetEquityUsd(l, marks) }));
  const treasury = riskEngine.getTreasurySnapshot(ledgers, marks);
  const risk = riskEngine.getRiskSnapshot(ledgers, marks);

  const onchainVaultUsdc = await solanaVault.readVaultUsdcBalance();
  const ledgerUsdc = ledgers.reduce((s, l) => s + Math.max(0, l.collateralUsd), 0);
  const assets: AssetLine[] = [
    onchainVaultUsdc !== null
      ? { label: "Prime Vault USDC (on-chain ATA)", usd: onchainVaultUsdc, source: "onchain" }
      : { label: "Prime Vault USDC (ledger, RPC offline)", usd: Number(ledgerUsdc.toFixed(2)), source: "engine" },
    { label: "Omnibus venue balances", usd: treasury.totalOmnibusCollateralUsd, source: "engine" },
    { label: "Insurance fund", usd: risk.insuranceFundUsd, source: "engine" },
  ];
  const epoch = solvency.computeEpoch(users, assets);

  if (process.env.SOLVENCY_ONCHAIN_MEMO === "1") {
    try {
      const att = await solanaVault.publishMemo(
        `prime-solvency:v1:${epoch.epoch}:${epoch.merkleRoot}:${epoch.totalLiabilitiesUsd}:${epoch.totalAssetsUsd}`
      );
      if (att) solvency.attachOnchainAttestation(epoch.epoch, att);
    } catch (err) {
      console.warn("[solvency] memo attestation failed:", err instanceof Error ? err.message : err);
    }
  }
  return epoch;
}

app.get("/api/solvency", (_req, res) => {
  res.json({
    latest: solvency.latest(),
    history: solvency.list().slice(0, 24),
    epochIntervalMs: SOLVENCY_EPOCH_MS,
    hashing: {
      leaf: 'sha256(0x00 || "<epoch>:<owner>:<equityE6>")',
      node: "sha256(0x01 || min(a,b) || max(a,b))",
    },
  });
});

app.get("/api/solvency/proof", (req, res) => {
  const owner = resolveOwner(req.query.owner);
  const epochNo = req.query.epoch ? Number(req.query.epoch) : undefined;
  const proof = solvency.proof(owner, epochNo);
  if (!proof) return res.status(404).json({ error: "No balance for this owner in that epoch yet" });
  res.json(proof);
});

// Serve production frontend bundle directly from the same origin when built
const __serverDir = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(__serverDir, "../../../apps/web/dist");
if (existsSync(path.join(WEB_DIST_DIR, "index.html"))) {
  app.use(express.static(WEB_DIST_DIR, { maxAge: "1h" }));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/") || req.path.startsWith("/ws")) {
      return next();
    }
    res.sendFile(path.join(WEB_DIST_DIR, "index.html"));
  });
}

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", perMessageDeflate: false });

/**
 * Streaming model: each client subscribes to one market. Subscribed ("hot")
 * markets are re-polled every HOT_POLL_INTERVAL_MS and pushed only when the
 * book changed; everything else rides the slower background cycle. Payloads
 * carry the top of the consolidated book, not all 24 markets.
 */
const HOT_POLL_INTERVAL_MS = Number(process.env.HOT_POLL_INTERVAL_MS ?? 1000);
const STREAM_DEPTH = 24;
const clientSymbol = new Map<WebSocket, MarketSymbol>();
const lastSentSig = new WeakMap<WebSocket, string>();
const framed = new Map<MarketSymbol, { at: number; sig: string; payload: string }>();

function streamBook(book: UnifiedBook): UnifiedBook {
  const venues = Object.fromEntries(
    Object.entries(book.venues).map(([v, snap]) => [v, { ...snap, bids: [], asks: [] }])
  ) as unknown as UnifiedBook["venues"];
  return {
    ...book,
    bids: book.bids.slice(0, STREAM_DEPTH),
    asks: book.asks.slice(0, STREAM_DEPTH),
    venues,
  };
}

/** Serialize once per book version; the signature ignores timestamps so unchanged books are not re-sent. */
function frameFor(symbol: MarketSymbol) {
  const book = books.get(symbol);
  if (!book) return null;
  const hit = framed.get(symbol);
  if (hit && hit.at === book.updatedAt) return hit;
  const lv = (l: { price: number; size: number; venue: string }) => `${l.price}:${l.size}:${l.venue}`;
  const sig = [
    book.bids.slice(0, STREAM_DEPTH).map(lv).join(","),
    book.asks.slice(0, STREAM_DEPTH).map(lv).join(","),
    Object.values(book.venues).map((v) => (v.healthy ? 1 : 0)).join(""),
  ].join("|");
  const frame = {
    at: book.updatedAt,
    sig,
    payload: JSON.stringify({ type: "book", symbol, book: streamBook(book) }),
  };
  framed.set(symbol, frame);
  return frame;
}

function sendBook(client: WebSocket, symbol: MarketSymbol, force = false) {
  const frame = frameFor(symbol);
  if (!frame || client.readyState !== 1) return;
  const key = `${symbol}#${frame.sig}`;
  if (!force && lastSentSig.get(client) === key) return;
  lastSentSig.set(client, key);
  client.send(frame.payload);
}

function marksSnapshot(): Partial<Record<MarketSymbol, number>> {
  const mids: Partial<Record<MarketSymbol, number>> = {};
  for (const [sym, b] of books.entries()) if (b.midPrice > 0) mids[sym] = b.midPrice;
  return mids;
}

wss.on("connection", (client) => {
  clientSymbol.set(client, "SOL");
  sendBook(client, "SOL", true);
  client.send(JSON.stringify({ type: "account", account: getAccountSnapshot(), mids: marksSnapshot() }));
  client.on("message", (raw) => {
    try {
      const msg = JSON.parse(String(raw)) as { type?: string; symbol?: string };
      const sym = String(msg.symbol ?? "").toUpperCase() as MarketSymbol;
      if (msg.type === "subscribe" && SUPPORTED_MARKETS.includes(sym)) {
        clientSymbol.set(client, sym);
        sendBook(client, sym, true);
        if (!books.has(sym)) void refreshMarket(sym).then(() => sendBook(client, sym, true));
      }
    } catch {
      // ignore malformed client frames
    }
  });
  client.on("close", () => clientSymbol.delete(client));
});

function hotSymbols(): MarketSymbol[] {
  return [...new Set(clientSymbol.values())];
}

async function hotLoop() {
  const started = Date.now();
  const hot = hotSymbols();
  if (hot.length > 0) {
    await Promise.all(hot.map((sym) => refreshMarket(sym))).catch(() => {});
    for (const [client, sym] of clientSymbol) sendBook(client, sym);
  }
  setTimeout(hotLoop, Math.max(100, HOT_POLL_INTERVAL_MS - (Date.now() - started)));
}

function broadcastTick() {
  // Continuous automated liquidation keeper sweep on every live mark tick
  riskEngine.sweepAndLiquidate(
    accountStore.getAllLedgers(),
    getMarks(),
    () => accountStore.save(),
    "auto_keeper"
  );
  if (wss.clients.size === 0) return;
  const payload = JSON.stringify({
    type: "account",
    account: getAccountSnapshot(),
    mids: marksSnapshot(),
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(payload);
  }
}

async function start() {
  await accountStore.init();
  console.log(`[accountStore] ledger backend: ${accountStore.backend.name}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => {
      accountStore
        .flush()
        .then(() => accountStore.backend.close?.())
        .finally(() => process.exit(0));
    });
  }
  await solanaVault.bootstrap();
  const defaultLedger = accountStore.getOrCreate(solanaVault.status.keeperPubkey);
  if (solanaVault.status.ready) {
    const existing = await solanaVault.readMarginAccount();
    if (existing?.initialized && defaultLedger.recentReceipts.length === 0) {
      defaultLedger.collateralUsd = existing.collateralUsdc;
      defaultLedger.pacificaNonce = existing.pacificaAttestationNonce;
      accountStore.save();
    }
  } else {
    console.warn(
      `[prime-vault] Solana RPC unavailable (${solanaVault.status.initError}); running in off-chain mode`
    );
  }

  await refreshAllBooks(false);
  await runSolvencyEpoch().catch((err) => console.warn("[solvency] epoch failed:", err));
  setInterval(() => {
    runSolvencyEpoch().catch((err) => console.warn("[solvency] epoch failed:", err));
  }, SOLVENCY_EPOCH_MS);
  const backgroundLoop = async () => {
    const started = Date.now();
    await refreshAllBooks(false).catch((err) => console.warn("[books] refresh failed:", err));
    broadcastTick();
    setTimeout(backgroundLoop, Math.max(250, POLL_INTERVAL_MS - (Date.now() - started)));
  };
  setTimeout(backgroundLoop, POLL_INTERVAL_MS);
  setTimeout(hotLoop, HOT_POLL_INTERVAL_MS);

  const authMode = resolveAuthMode();
  if (authMode === "enforce" && !process.env.PRIVY_APP_SECRET) {
    console.warn(
      "[auth] PRIME_AUTH_MODE=enforce without PRIVY_APP_SECRET: write routes require a valid Privy JWT, but owner->wallet binding is disabled"
    );
  }
  console.log(`[auth] write-route auth mode: ${authMode}`);

  server.listen(PORT, () => {
    console.log(
      `[prime-broker-engine] listening on http://localhost:${PORT} | Solana ${solanaVault.status.ready ? "LIVE" : "OFFLINE"} (${solanaVault.status.programId})`
    );
  });
}

start().catch((err) => {
  console.error("Failed to start prime-broker-engine:", err);
  process.exit(1);
});
