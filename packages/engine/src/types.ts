export type VenueId =
  | "phoenix"
  | "pacifica"
  | "backpack"
  | "imperial"
  | "bullet"
  | "velocity"
  | "jupiter"
  | "gmtrade";

export const ALL_VENUES: VenueId[] = [
  "phoenix",
  "pacifica",
  "backpack",
  "imperial",
  "bullet",
  "velocity",
  "jupiter",
  "gmtrade",
];

/**
 * How a venue prices fills. `clob` venues expose a real L2 book; `oracle_pool`
 * venues (Jupiter Perps, GMTrade) fill against an LP pool at the oracle price
 * plus open fee and size-dependent price impact, executed by keepers.
 */
export type VenueLiquidityModel = "clob" | "oracle_pool";

export type Side = "buy" | "sell";

export type MarketSymbol =
  | "SOL"
  | "BTC"
  | "ETH"
  | "HYPE"
  | "SUI"
  | "JUP"
  | "AAVE"
  | "DOGE"
  | "XRP"
  | "AVAX"
  | "BNB"
  | "LINK"
  | "ADA"
  | "ARB"
  | "LTC"
  | "NEAR"
  | "UNI"
  | "CRV"
  | "ENA"
  | "TAO"
  | "WLD"
  | "VIRTUAL"
  | "PUMP"
  | "FARTCOIN";

export const SUPPORTED_MARKETS: MarketSymbol[] = [
  "SOL",
  "BTC",
  "ETH",
  "HYPE",
  "SUI",
  "JUP",
  "AAVE",
  "DOGE",
  "XRP",
  "AVAX",
  "BNB",
  "LINK",
  "ADA",
  "ARB",
  "LTC",
  "NEAR",
  "UNI",
  "CRV",
  "ENA",
  "TAO",
  "WLD",
  "VIRTUAL",
  "PUMP",
  "FARTCOIN",
];

export const MARKET_IDS: Record<MarketSymbol, number> = Object.fromEntries(
  SUPPORTED_MARKETS.map((sym, idx) => [sym, idx])
) as Record<MarketSymbol, number>;

export const VENUE_TAKER_FEE_BPS: Record<VenueId, number> = {
  phoenix: 3.5,
  pacifica: 4.0,
  backpack: 5.0,
  imperial: 1.0,
  // Bullet exchangeInfo reports 0 bps maker/taker on every market (Dec 2026 launch schedule).
  bullet: Number(process.env.BULLET_TAKER_FEE_BPS ?? 0),
  // Velocity /stats/markets: taker 0.0002 (2 bps), maker -0.25 bps rebate.
  velocity: 2.0,
  // Jupiter perps-api pool-info: openFeePercent 0.06 (6 bps), plus price-impact fee.
  jupiter: 6.0,
  // GMTrade (GMX-Solana) open/close fee is 4-6 bps depending on pool balance; we quote the upper end.
  gmtrade: 6.0,
};

export interface VenueMeta {
  id: VenueId;
  name: string;
  shortCode: string;
  tag: string;
  takerFeeBps: number;
  executionPath:
    | "solana-pinocchio-cpi"
    | "pacifica-agent-key-omnibus"
    | "backpack-solana-clob"
    | "imperial-armada-clob"
    | "bullet-delegate-key-clob"
    | "velocity-sdk-dlob"
    | "jupiter-position-request-keeper"
    | "gmtrade-keeper-order";
  liquidityModel: VenueLiquidityModel;
}

export const VENUE_META: Record<VenueId, VenueMeta> = {
  phoenix: {
    id: "phoenix",
    name: "Phoenix Perps",
    shortCode: "PHX",
    tag: "P",
    takerFeeBps: 3.5,
    executionPath: "solana-pinocchio-cpi",
    liquidityModel: "clob",
  },
  pacifica: {
    id: "pacifica",
    name: "Pacifica",
    shortCode: "PAC",
    tag: "C",
    takerFeeBps: 4.0,
    executionPath: "pacifica-agent-key-omnibus",
    liquidityModel: "clob",
  },
  backpack: {
    id: "backpack",
    name: "Backpack Perps",
    shortCode: "BPX",
    tag: "B",
    takerFeeBps: 5.0,
    executionPath: "backpack-solana-clob",
    liquidityModel: "clob",
  },
  imperial: {
    id: "imperial",
    name: "Imperial Armada",
    shortCode: "IMP",
    tag: "I",
    takerFeeBps: 1.0,
    executionPath: "imperial-armada-clob",
    liquidityModel: "clob",
  },
  bullet: {
    id: "bullet",
    name: "Bullet",
    shortCode: "BLT",
    tag: "L",
    takerFeeBps: VENUE_TAKER_FEE_BPS.bullet,
    executionPath: "bullet-delegate-key-clob",
    liquidityModel: "clob",
  },
  velocity: {
    id: "velocity",
    name: "Velocity",
    shortCode: "VEL",
    tag: "V",
    takerFeeBps: 2.0,
    executionPath: "velocity-sdk-dlob",
    liquidityModel: "clob",
  },
  jupiter: {
    id: "jupiter",
    name: "Jupiter Perps",
    shortCode: "JUP",
    tag: "J",
    takerFeeBps: 6.0,
    executionPath: "jupiter-position-request-keeper",
    liquidityModel: "oracle_pool",
  },
  gmtrade: {
    id: "gmtrade",
    name: "GMTrade",
    shortCode: "GMT",
    tag: "G",
    takerFeeBps: 6.0,
    executionPath: "gmtrade-keeper-order",
    liquidityModel: "oracle_pool",
  },
};

export interface OrderbookLevel {
  price: number;
  size: number;
  venue: VenueId;
  /** Fee-adjusted effective price used by the Smart Order Router */
  effectivePrice: number;
}

export type PriceLevel = OrderbookLevel;

export interface VenueBookSnapshot {
  venue: VenueId;
  symbol: MarketSymbol;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  midPrice?: number | null;
  spreadBps?: number | null;
  takerFeeBps?: number;
  updatedAt: number;
  latencyMs: number;
  healthy: boolean;
  error?: string;
  slotOrSeq?: number | null;
}

export interface UnifiedBook {
  symbol: MarketSymbol;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  bestBid: OrderbookLevel | null;
  bestAsk: OrderbookLevel | null;
  midPrice: number;
  spreadUsd: number;
  spreadBps: number;
  arbEdgeBps: number;
  venues: Record<VenueId, VenueBookSnapshot>;
  updatedAt: number;
}

export interface VenueComparison {
  venue: VenueId;
  fillable: boolean;
  avgEffectivePrice: number | null;
  slippageBps: number | null;
}

export interface RouteLeg {
  venue: VenueId;
  side: Side;
  size: number;
  notionalUsd: number;
  avgRawPrice: number;
  avgEffectivePrice: number;
  feeBps: number;
  feeUsd: number;
  sharePct: number;
  executionPath: VenueMeta["executionPath"];
}

export interface RoutePlan {
  symbol: MarketSymbol;
  side: Side;
  requestedSize: number;
  filledSize: number;
  legs: RouteLeg[];
  avgRawPrice: number;
  avgEffectivePrice: number;
  totalNotionalUsd: number;
  totalFeeUsd: number;
  midPrice: number;
  slippageBps: number;
  singleVenue: Record<VenueId, VenueComparison>;
  savingsVsBestSingleBps: number;
  savingsVsBestSingleUsd: number;
  /** Cheapest venue that could have filled the whole order alone (null when none could). */
  bestSingleVenue: VenueId | null;
  bestSingleEffectivePrice: number | null;
}

/** Per-order proof of what smart routing saved versus trading on one venue. */
export interface SavingsReceipt {
  routedEffectivePrice: number;
  bestSingleVenue: VenueId | null;
  bestSingleEffectivePrice: number | null;
  /** True when no single venue had enough depth for the full size. */
  noSingleVenueCouldFill: boolean;
  savedBps: number;
  savedUsd: number;
  venuesUsed: number;
}

export interface CrossVenuePosition {
  symbol: MarketSymbol;
  marketId: number;
  phoenixBase: number;
  pacificaBase: number;
  backpackBase: number;
  imperialBase: number;
  phoenixEntry: number;
  pacificaEntry: number;
  backpackEntry: number;
  imperialEntry: number;
  /** Legs on venues added after the original four. Optional so stored ledgers stay valid. */
  bulletBase?: number;
  velocityBase?: number;
  jupiterBase?: number;
  gmtradeBase?: number;
  bulletEntry?: number;
  velocityEntry?: number;
  jupiterEntry?: number;
  gmtradeEntry?: number;
  markPrice: number;
  netBase: number;
  hedgedBase: number;
  unrealizedPnlUsd: number;
}

export interface MarginSummary {
  collateralUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  equityUsd: number;
  grossNotionalUsd: number;
  netNotionalUsd: number;
  hedgedNotionalUsd: number;
  isolatedInitialMarginUsd: number;
  unifiedInitialMarginUsd: number;
  unifiedMaintenanceMarginUsd: number;
  freeCollateralUsd: number;
  capitalSavedUsd: number;
  capitalSavedPct: number;
  marginUtilizationPct: number;
  isLiquidatable: boolean;
}

export interface ExecutionReceipt {
  id: string;
  timestamp: number;
  type: "sor-trade" | "cross-venue-hedge" | "deposit" | "withdraw";
  symbol?: MarketSymbol;
  summary: string;
  legs: RouteLeg[];
  savings?: SavingsReceipt;
  solanaTx?: {
    signature: string;
    slot: number;
    cluster: string;
    explorerUrl: string;
    instruction?: string;
    programId?: string;
    pda?: string;
  };
  phoenixCpiInstruction?: {
    programId: string;
    discriminator: string;
    pdaAuthoritySeed: string;
    hawkeyeMarginVerified: boolean;
  };
  pacificaAttestation?: {
    nonce: number;
    agentSigned: boolean;
    network: string;
    liveMode?: "live_mainnet" | "live_testnet" | "paper" | "attested_preview" | "simulated_book" | "failed";
    orderId?: string;
    error?: string;
  };
  /** "paper" = filled in the Prime ledger only; "live" = sent to venues. */
  executionMode?: "paper" | "live";
  venueFills?: Array<{ venue: VenueId; side: Side; baseSize: number; mode: string; orderId?: string }>;
}

export interface PrimeAccountState {
  owner: string;
  programId: string;
  vaultPda: string;
  marginPda: string;
  phoenixAuthorityPda: string;
  solanaConnected: boolean;
  solanaCluster: string;
  collateralUsd: number;
  realizedPnlUsd: number;
  pacificaNonce: number;
  margin: MarginSummary;
  positions: Record<MarketSymbol, CrossVenuePosition>;
  recentReceipts: ExecutionReceipt[];
}
