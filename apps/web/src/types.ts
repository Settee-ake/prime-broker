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

export const VENUE_LABELS: Record<
  VenueId,
  { short: string; name: string; color: string; path: string; logoUrl: string }
> = {
  phoenix: {
    short: "PHX",
    name: "Phoenix Perps",
    color: "#FFA548",
    path: "Solana Pinocchio CPI",
    logoUrl: "/venues/phoenix.svg",
  },
  pacifica: {
    short: "PAC",
    name: "Pacifica",
    color: "#14F195",
    path: "Ed25519 Agent Omnibus",
    logoUrl: "/venues/pacifica.png",
  },
  backpack: {
    short: "BPK",
    name: "Backpack",
    color: "#E33E3F",
    path: "Backpack Perp CLOB",
    logoUrl: "/venues/backpack.png",
  },
  imperial: {
    short: "IMP",
    name: "Imperial Armada",
    color: "#3B82F6",
    path: "Imperial Armada CLOB",
    logoUrl: "/venues/imperial.png",
  },
  bullet: {
    short: "BLT",
    name: "Bullet",
    color: "#F5C542",
    path: "Bullet Delegate-Key CLOB",
    logoUrl: "/venues/bullet.svg",
  },
  velocity: {
    short: "VEL",
    name: "Velocity",
    color: "#A78BFA",
    path: "Velocity DLOB + vAMM",
    logoUrl: "/venues/velocity.svg",
  },
  jupiter: {
    short: "JUP",
    name: "Jupiter Perps",
    color: "#22D3EE",
    path: "JLP Oracle Pool (keeper)",
    logoUrl: "/venues/jupiter.svg",
  },
  gmtrade: {
    short: "GMT",
    name: "GMTrade",
    color: "#6366F1",
    path: "GMX-Solana Oracle Pool (keeper)",
    logoUrl: "/venues/gmtrade.svg",
  },
};

export type Side = "buy" | "sell";
export type TokenCategory = "L1" | "DeFi" | "AI" | "Meme" | "Perps";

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

export interface MarketSummaryItem {
  symbol: MarketSymbol;
  name: string;
  category: TokenCategory;
  accentColor: string;
  iconUrl: string;
  maxLeverage: number;
  midPrice: number;
  spreadBps: number;
  arbEdgeBps: number;
  phoenixHealthy: boolean;
  pacificaHealthy: boolean;
  backpackHealthy: boolean;
  imperialHealthy: boolean;
  activeVenueCount: number;
  updatedAt: number;
}

export interface TokenListItem {
  symbol: MarketSymbol;
  name: string;
  category: TokenCategory;
  accentColor: string;
  iconUrl: string;
  maxLeverage: number;
  priceDecimals: number;
  sizeDecimals: number;
  description: string;
  midPrice: number;
  spreadBps: number;
  fundingSpreadAprPct: number;
  bestLongVenue: VenueId;
  bestShortVenue: VenueId;
  volume24hUsd: number;
  activeVenues: VenueId[];
}

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StressTestResult {
  shockPct: number;
  unified: {
    equityUsd: number;
    maintenanceMarginUsd: number;
    freeCollateralUsd: number;
    liquidated: boolean;
  };
  isolated: {
    phoenixEquityUsd: number;
    phoenixMmUsd: number;
    phoenixLiquidated: boolean;
    pacificaEquityUsd: number;
    pacificaMmUsd: number;
    pacificaLiquidated: boolean;
    anyLiquidated: boolean;
  };
}

export interface OrderbookLevel {
  price: number;
  size: number;
  venue: VenueId;
  effectivePrice: number;
  orders?: number;
}

export interface VenueBookSnapshot {
  venue: VenueId;
  symbol: MarketSymbol;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  slotOrSeq?: number | null;
  latencyMs: number;
  updatedAt: number;
  healthy: boolean;
  error?: string;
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
  executionPath:
    | "solana-pinocchio-cpi"
    | "pacifica-agent-key-omnibus"
    | "backpack-perp-clob"
    | "imperial-armada-clob"
    | "bullet-delegate-key-clob"
    | "velocity-sdk-dlob"
    | "jupiter-position-request-keeper"
    | "gmtrade-keeper-order";
}

export interface VenueComparison {
  venue: VenueId;
  fillable: boolean;
  avgEffectivePrice: number | null;
  slippageBps: number | null;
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
  bestSingleVenue?: VenueId | null;
  bestSingleEffectivePrice?: number | null;
}

export interface CrossVenuePosition {
  symbol: MarketSymbol;
  marketId: number;
  phoenixBase: number;
  pacificaBase: number;
  backpackBase?: number;
  imperialBase?: number;
  phoenixEntry: number;
  pacificaEntry: number;
  backpackEntry?: number;
  imperialEntry?: number;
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

export interface FundingArbOpportunity {
  symbol: string;
  phoenixMark: number;
  pacificaMark: number;
  backpackMark?: number;
  markSpreadBps: number;
  phoenixHourlyPct: number;
  phoenixAprPct: number;
  pacificaHourlyPct: number;
  pacificaAprPct: number;
  backpackHourlyPct?: number;
  backpackAprPct?: number;
  spreadAprPct: number;
  longVenue: VenueId;
  shortVenue: VenueId;
  isolatedRoeAprPct: number;
  unifiedPrimeRoeAprPct: number;
  capitalEfficiencyMultiplier: number;
  pacificaVolume24hUsd: number;
  phoenixOpenInterestBase: number;
  timestampMs: number;
}

export interface SavingsReceipt {
  routedEffectivePrice: number;
  bestSingleVenue: VenueId | null;
  bestSingleEffectivePrice: number | null;
  noSingleVenueCouldFill: boolean;
  savedBps: number;
  savedUsd: number;
  venuesUsed: number;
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
    explorerUrl: string;
    programId?: string;
    pda?: string;
    cluster: string;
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
    liveMode?: "live_mainnet" | "live_testnet" | "attested_preview" | "simulated_book";
    orderId?: string;
  };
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
  positions: Record<MarketSymbol, CrossVenuePosition>;
  margin: MarginSummary;
  recentReceipts: ExecutionReceipt[];
}
