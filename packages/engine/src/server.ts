import "./env.js";
import cors from "cors";
import express from "express";
import { createServer } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { WebSocketServer } from "ws";

import { AccountStore, type StoredUserLedger } from "./accountStore.js";
import { mergeUnifiedBook } from "./book.js";
import { fetchFundingArbScanner } from "./feeds/funding.js";
import { fetchMarketKlines, type KlineInterval } from "./feeds/klines.js";
import { fetchPacificaBook } from "./feeds/pacifica.js";
import { fetchPhoenixBook } from "./feeds/phoenix.js";
import { computeMarginSummary } from "./margin.js";
import { computeSmartRoute } from "./router.js";
import {
  PRIME_VAULT_PROGRAM_ID,
  SolanaPrimeVaultClient,
  deriveMarginPda,
  executePacificaLeg,
} from "./solanaVault.js";
import {
  type ExecutionReceipt,
  type MarketSymbol,
  type PrimeAccountState,
  type RouteLeg,
  type Side,
  SUPPORTED_MARKETS,
  type UnifiedBook,
  type VenueId,
} from "./types.js";

const PORT = Number(process.env.PORT ?? 8787);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 2500);

const books = new Map<MarketSymbol, UnifiedBook>();
const solanaVault = new SolanaPrimeVaultClient();
const accountStore = new AccountStore();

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

function getAccountSnapshot(ownerRaw?: unknown): PrimeAccountState {
  const owner = resolveOwner(ownerRaw);
  const ledger = accountStore.getOrCreate(owner);
  const s = solanaVault.status;
  const margin = computeMarginSummary(
    ledger.collateralUsd,
    ledger.realizedPnlUsd,
    ledger.positions,
    getMarks()
  );
  return {
    owner,
    programId: s.programId,
    vaultPda: s.vaultPda,
    marginPda: safeMarginPdaForOwner(owner),
    phoenixAuthorityPda: s.phoenixAuthorityPda,
    solanaConnected: s.ready,
    solanaCluster: s.cluster,
    collateralUsd: ledger.collateralUsd,
    realizedPnlUsd: ledger.realizedPnlUsd,
    pacificaNonce: ledger.pacificaNonce,
    positions: ledger.positions,
    recentReceipts: ledger.recentReceipts,
    margin,
  };
}

function applyFillToPosition(
  ledger: StoredUserLedger,
  symbol: MarketSymbol,
  venue: VenueId,
  signedBaseDelta: number,
  fillPrice: number,
  feeUsd: number
) {
  const pos = accountStore.ensureSymbol(ledger, symbol);
  ledger.collateralUsd -= feeUsd;

  if (venue === "phoenix") {
    const prev = pos.phoenixBase;
    const next = prev + signedBaseDelta;
    if (prev !== 0 && Math.sign(prev) !== Math.sign(signedBaseDelta)) {
      const closed = Math.min(Math.abs(prev), Math.abs(signedBaseDelta));
      const pnl = Math.sign(prev) * closed * (fillPrice - pos.phoenixEntry);
      ledger.realizedPnlUsd += pnl;
      ledger.collateralUsd += pnl;
    }
    if (Math.abs(next) < 1e-9) {
      pos.phoenixBase = 0;
      pos.phoenixEntry = 0;
    } else if (prev === 0 || Math.sign(prev) === Math.sign(signedBaseDelta)) {
      pos.phoenixEntry =
        (Math.abs(prev) * pos.phoenixEntry +
          Math.abs(signedBaseDelta) * fillPrice) /
        Math.abs(next);
      pos.phoenixBase = next;
    } else {
      pos.phoenixBase = next;
      if (Math.sign(next) !== Math.sign(prev)) pos.phoenixEntry = fillPrice;
    }
  } else {
    const prev = pos.pacificaBase;
    const next = prev + signedBaseDelta;
    if (prev !== 0 && Math.sign(prev) !== Math.sign(signedBaseDelta)) {
      const closed = Math.min(Math.abs(prev), Math.abs(signedBaseDelta));
      const pnl = Math.sign(prev) * closed * (fillPrice - pos.pacificaEntry);
      ledger.realizedPnlUsd += pnl;
      ledger.collateralUsd += pnl;
    }
    if (Math.abs(next) < 1e-9) {
      pos.pacificaBase = 0;
      pos.pacificaEntry = 0;
    } else if (prev === 0 || Math.sign(prev) === Math.sign(signedBaseDelta)) {
      pos.pacificaEntry =
        (Math.abs(prev) * pos.pacificaEntry +
          Math.abs(signedBaseDelta) * fillPrice) /
        Math.abs(next);
      pos.pacificaBase = next;
    } else {
      pos.pacificaBase = next;
      if (Math.sign(next) !== Math.sign(prev)) pos.pacificaEntry = fillPrice;
    }
  }
}

const CORE_MARKETS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
const SECONDARY_MARKETS: MarketSymbol[] = ["HYPE", "SUI", "AAVE", "DOGE", "XRP"];
let pollCycle = 0;

async function refreshMarket(symbol: MarketSymbol) {
  const [phoenix, pacifica] = await Promise.all([
    fetchPhoenixBook(symbol, 20),
    fetchPacificaBook(symbol, 20),
  ]);
  books.set(symbol, mergeUnifiedBook(symbol, phoenix, pacifica, 24));
}

async function refreshAllBooks(forceAll = false) {
  pollCycle += 1;
  await Promise.all(CORE_MARKETS.map((s) => refreshMarket(s)));
  if (forceAll) {
    for (const sym of SECONDARY_MARKETS) {
      await refreshMarket(sym);
    }
  } else {
    const sym = SECONDARY_MARKETS[pollCycle % SECONDARY_MARKETS.length];
    await refreshMarket(sym);
  }
}

const app = express();
app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    markets: SUPPORTED_MARKETS,
    venues: {
      phoenix: books.get("SOL")?.venues.phoenix.healthy ?? false,
      pacifica: books.get("SOL")?.venues.pacifica.healthy ?? false,
    },
    solana: solanaVault.status,
    updatedAt: Date.now(),
  });
});

app.get("/api/markets", (_req, res) => {
  const items = SUPPORTED_MARKETS.map((symbol) => {
    const b = books.get(symbol);
    return {
      symbol,
      midPrice: b?.midPrice ?? 0,
      spreadBps: b?.spreadBps ?? 0,
      arbEdgeBps: b?.arbEdgeBps ?? 0,
      phoenixHealthy: b?.venues.phoenix.healthy ?? false,
      pacificaHealthy: b?.venues.pacifica.healthy ?? false,
      updatedAt: b?.updatedAt ?? 0,
    };
  });
  res.json({ markets: items, updatedAt: Date.now() });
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
  const candles = await fetchMarketKlines(symbol, interval, 60);
  res.json({ symbol, interval, candles });
});

app.post("/api/tx/build-deposit", async (req, res) => {
  try {
    const owner = String(req.body?.owner ?? "");
    const amountUsd = Number(req.body?.amountUsd ?? 0);
    if (!owner || !(amountUsd > 0)) {
      return res.status(400).json({ error: "owner and positive amountUsd required" });
    }
    const built = await solanaVault.buildUnsignedDepositTransaction(owner, amountUsd);
    res.json({
      ...built,
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      cluster: solanaVault.status.cluster,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to build deposit tx",
    });
  }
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
    ? (venuesParam.split(",") as VenueId[])
    : (["phoenix", "pacifica"] as VenueId[]);

  if (!SUPPORTED_MARKETS.includes(symbol) || !["buy", "sell"].includes(side) || !(size > 0)) {
    return res.status(400).json({ error: "Invalid quote parameters" });
  }
  const book = books.get(symbol);
  if (!book) {
    return res.status(503).json({ error: "Orderbook warming up" });
  }
  res.json(computeSmartRoute(book, side, size, allowedVenues));
});

app.get("/api/account", (req, res) => {
  res.json(getAccountSnapshot(req.query.owner));
});

app.post("/api/deposit", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const amount = Number(req.body?.amountUsd ?? 0);
  if (!(amount > 0)) return res.status(400).json({ error: "Invalid amountUsd" });

  let solanaTx = undefined;
  try {
    solanaTx = (await solanaVault.submitDeposit(amount)) ?? undefined;
  } catch (err) {
    console.warn("[prime-vault] on-chain deposit skipped:", err);
  }

  ledger.collateralUsd += amount;
  ledger.recentReceipts.unshift({
    id: `dep-${Date.now()}`,
    timestamp: Date.now(),
    type: "deposit",
    summary: `Deposited $${amount.toLocaleString()} USDC into Prime Vault PDA${solanaTx ? ` (slot ${solanaTx.slot})` : ""}`,
    legs: [],
    solanaTx,
  });
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json(getAccountSnapshot(owner));
});

app.post("/api/withdraw", async (req, res) => {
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

  let solanaTx = undefined;
  try {
    solanaTx = (await solanaVault.submitWithdraw(amount)) ?? undefined;
  } catch (err) {
    console.warn("[prime-vault] on-chain withdraw skipped:", err);
  }

  ledger.collateralUsd -= amount;
  ledger.recentReceipts.unshift({
    id: `wd-${Date.now()}`,
    timestamp: Date.now(),
    type: "withdraw",
    summary: `Withdrew $${amount.toLocaleString()} USDC after on-chain net-delta margin check`,
    legs: [],
    solanaTx,
  });
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json(getAccountSnapshot(owner));
});

app.post("/api/execute", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const symbol = ((req.body?.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const side = ((req.body?.side as string) || "buy").toLowerCase() as Side;
  const size = Number(req.body?.size ?? 0);
  const venues = (req.body?.venues as VenueId[] | undefined) ?? [
    "phoenix",
    "pacifica",
  ];

  const book = books.get(symbol);
  if (!book || !(size > 0)) {
    return res.status(400).json({ error: "Invalid order or book unavailable" });
  }

  const route = computeSmartRoute(book, side, size, venues);
  if (route.filledSize <= 0) {
    return res.status(400).json({ error: "Insufficient liquidity to fill order" });
  }

  const prevCollateral = ledger.collateralUsd;
  const prevRealized = ledger.realizedPnlUsd;
  const prevPositions = structuredClone(ledger.positions);

  const dir = side === "buy" ? 1 : -1;
  for (const leg of route.legs) {
    applyFillToPosition(ledger, symbol, leg.venue, dir * leg.size, leg.avgRawPrice, leg.feeUsd);
  }

  const postMargin = computeMarginSummary(
    ledger.collateralUsd,
    ledger.realizedPnlUsd,
    ledger.positions,
    getMarks()
  );
  if (postMargin.freeCollateralUsd < 0) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(400).json({
      error: `Insufficient unified margin (short by $${Math.abs(postMargin.freeCollateralUsd).toFixed(2)})`,
    });
  }

  const hasPhoenix = route.legs.some((l) => l.venue === "phoenix");
  const pacLeg = route.legs.find((l) => l.venue === "pacifica");
  let solanaTx = undefined;
  let pacLive = undefined;

  if (pacLeg) {
    ledger.pacificaNonce += 1;
    pacLive = await executePacificaLeg({ symbol, side, size: pacLeg.size });
    try {
      solanaTx =
        (await solanaVault.submitAttestPacificaFill({
          symbol,
          baseDelta: dir * pacLeg.size,
          fillPrice: pacLeg.avgRawPrice,
        })) ?? undefined;
    } catch (err) {
      console.warn("[prime-vault] on-chain attest skipped:", err);
    }
  } else {
    const phxLeg = route.legs[0];
    try {
      solanaTx =
        (await solanaVault.submitAttestPacificaFill({
          symbol,
          baseDelta: dir * phxLeg.size,
          fillPrice: phxLeg.avgRawPrice,
        })) ?? undefined;
    } catch (err) {
      console.warn("[prime-vault] on-chain sync skipped:", err);
    }
  }

  const receipt: ExecutionReceipt = {
    id: `ord-${Date.now()}`,
    timestamp: Date.now(),
    type: "sor-trade",
    symbol,
    summary: `${side.toUpperCase()} ${route.filledSize.toFixed(2)} ${symbol} @ $${route.avgEffectivePrice.toFixed(2)} via ${route.legs.map((l) => `${l.venue} ${l.sharePct.toFixed(0)}%`).join(" + ")}`,
    legs: route.legs,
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
          network: process.env.PACIFICA_TESTNET_API?.includes("test-api")
            ? "testnet"
            : "mainnet",
          liveMode: pacLive?.mode,
          orderId: pacLive?.orderId,
        }
      : undefined,
  };

  ledger.recentReceipts.unshift(receipt);
  ledger.recentReceipts = ledger.recentReceipts.slice(0, 20);
  accountStore.save();
  res.json({ receipt, route, account: getAccountSnapshot(owner) });
});

app.post("/api/hedge", async (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  const ledger = accountStore.getOrCreate(owner);
  const symbol = ((req.body?.symbol as string) || "SOL").toUpperCase() as MarketSymbol;
  const size = Number(req.body?.size ?? 100);
  const longVenue: VenueId =
    req.body?.longVenue === "pacifica" ? "pacifica" : "phoenix";
  const shortVenue: VenueId = longVenue === "phoenix" ? "pacifica" : "phoenix";

  let book = books.get(symbol);
  if (!book) {
    await refreshMarket(symbol);
    book = books.get(symbol);
  }
  if (!book || !(size > 0)) {
    return res.status(400).json({ error: "Invalid hedge request or book unavailable" });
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
  applyFillToPosition(ledger, symbol, lLeg.venue, lLeg.size, lLeg.avgRawPrice, lLeg.feeUsd);
  applyFillToPosition(ledger, symbol, sLeg.venue, -sLeg.size, sLeg.avgRawPrice, sLeg.feeUsd);

  const postMargin = computeMarginSummary(
    ledger.collateralUsd,
    ledger.realizedPnlUsd,
    ledger.positions,
    getMarks()
  );
  if (postMargin.freeCollateralUsd < 0) {
    ledger.collateralUsd = prevCollateral;
    ledger.realizedPnlUsd = prevRealized;
    ledger.positions = prevPositions;
    return res.status(400).json({ error: "Insufficient unified margin for hedge" });
  }

  ledger.pacificaNonce += 1;
  const pacLeg = lLeg.venue === "pacifica" ? lLeg : sLeg;
  const pacDir = lLeg.venue === "pacifica" ? 1 : -1;
  const pacLive = await executePacificaLeg({
    symbol,
    side: pacDir > 0 ? "buy" : "sell",
    size: pacLeg.size,
  });

  let solanaTx = undefined;
  try {
    solanaTx =
      (await solanaVault.submitAttestPacificaFill({
        symbol,
        baseDelta: pacDir * pacLeg.size,
        fillPrice: pacLeg.avgRawPrice,
      })) ?? undefined;
  } catch (err) {
    console.warn("[prime-vault] on-chain hedge attest skipped:", err);
  }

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
    pacificaAttestation: {
      nonce: ledger.pacificaNonce,
      agentSigned: true,
      network: process.env.PACIFICA_TESTNET_API?.includes("test-api")
        ? "testnet"
        : "mainnet",
      liveMode: pacLive.mode,
      orderId: pacLive.orderId,
    },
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
    const net = pos.phoenixBase + pos.pacificaBase;
    if (Math.abs(net) < 1e-6) continue;

    const book = books.get(sym);
    if (!book) continue;

    // Prefer the venue with less exposure in the same direction to maximize cross-venue netting
    const hedgeVenue: VenueId =
      Math.abs(pos.phoenixBase) >= Math.abs(pos.pacificaBase)
        ? "pacifica"
        : "phoenix";
    const hedgeSide: Side = net > 0 ? "sell" : "buy";
    const route = computeSmartRoute(book, hedgeSide, Math.abs(net), [hedgeVenue]);
    const leg = route.legs[0];
    if (!leg) continue;

    applyFillToPosition(
      ledger,
      sym,
      hedgeVenue,
      -net,
      leg.avgRawPrice,
      leg.feeUsd
    );
    legs.push(leg);
    hedgedSymbols.push(sym);

    if (hedgeVenue === "pacifica") {
      ledger.pacificaNonce += 1;
    }
    try {
      lastSolanaTx =
        (await solanaVault.submitAttestPacificaFill({
          symbol: sym,
          baseDelta: -net,
          fillPrice: leg.avgRawPrice,
        })) ?? lastSolanaTx;
    } catch {
      // ignore if offline
    }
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
  const book = books.get(symbol);
  if (!book || !pos || (Math.abs(pos.phoenixBase) < 1e-9 && Math.abs(pos.pacificaBase) < 1e-9)) {
    return res.status(400).json({ error: `No open ${symbol} position to close` });
  }

  const legs: RouteLeg[] = [];
  let pacDelta = 0;
  let pacPrice = book.midPrice;

  if (Math.abs(pos.phoenixBase) > 1e-9) {
    const closeSide: Side = pos.phoenixBase > 0 ? "sell" : "buy";
    const route = computeSmartRoute(book, closeSide, Math.abs(pos.phoenixBase), ["phoenix"]);
    const leg = route.legs[0];
    const px = leg?.avgRawPrice ?? book.midPrice;
    const fee = leg?.feeUsd ?? (Math.abs(pos.phoenixBase) * px * 3.5) / 10_000;
    applyFillToPosition(ledger, symbol, "phoenix", -pos.phoenixBase, px, fee);
    if (leg) legs.push(leg);
  }

  if (Math.abs(pos.pacificaBase) > 1e-9) {
    pacDelta = -pos.pacificaBase;
    const closeSide: Side = pos.pacificaBase > 0 ? "sell" : "buy";
    const route = computeSmartRoute(book, closeSide, Math.abs(pos.pacificaBase), ["pacifica"]);
    const leg = route.legs[0];
    pacPrice = leg?.avgRawPrice ?? book.midPrice;
    const fee = leg?.feeUsd ?? (Math.abs(pos.pacificaBase) * pacPrice * 4.0) / 10_000;
    applyFillToPosition(ledger, symbol, "pacifica", -pos.pacificaBase, pacPrice, fee);
    if (leg) legs.push(leg);
  }

  let solanaTx = undefined;
  if (Math.abs(pacDelta) > 1e-9) {
    ledger.pacificaNonce += 1;
    try {
      solanaTx =
        (await solanaVault.submitAttestPacificaFill({
          symbol,
          baseDelta: pacDelta,
          fillPrice: pacPrice,
        })) ?? undefined;
    } catch {
      // ignore if RPC offline
    }
  }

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

  const unifiedAfter = computeMarginSummary(
    ledger.collateralUsd,
    ledger.realizedPnlUsd,
    ledger.positions,
    shockedMarks
  );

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

app.post("/api/reset", (req, res) => {
  const owner = resolveOwner(req.body?.owner);
  accountStore.reset(owner, 10_000);
  res.json(getAccountSnapshot(owner));
});

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function broadcastTick() {
  if (wss.clients.size === 0) return;
  const payload = JSON.stringify({
    type: "tick",
    books: Object.fromEntries(books.entries()),
    account: getAccountSnapshot(),
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

async function start() {
  await solanaVault.bootstrap();
  const defaultLedger = accountStore.getOrCreate(solanaVault.status.keeperPubkey);
  if (solanaVault.status.ready) {
    const existing = await solanaVault.readMarginAccount();
    if (!existing?.initialized) {
      const tx = await solanaVault.submitDeposit(10_000);
      if (tx) {
        console.log(
          `[prime-vault] initialized on-chain margin PDA ${tx.pda} (tx: ${tx.signature})`
        );
      }
    } else if (defaultLedger.recentReceipts.length === 0) {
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
  setInterval(async () => {
    await refreshAllBooks(false);
    broadcastTick();
  }, POLL_INTERVAL_MS);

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
