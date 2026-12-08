export type VenueId = "phoenix" | "pacifica" | "backpack" | "imperial";

export const ALL_VENUES: VenueId[] = [
  "phoenix",
  "pacifica",
  "backpack",
  "imperial",
];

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
    | "imperial-armada-clob";
}

export const VENUE_META: Record<VenueId, VenueMeta> = {
  phoenix: {
    id: "phoenix",
    name: "Phoenix Perps",
    shortCode: "PHX",
    tag: "P",
    takerFeeBps: 3.5,
    executionPath: "solana-pinocchio-cpi",
  },
  pacifica: {
    id: "pacifica",
    name: "Pacifica",
    shortCode: "PAC",
    tag: "C",
    takerFeeBps: 4.0,
    executionPath: "pacifica-agent-key-omnibus",
  },
  backpack: {
    id: "backpack",
    name: "Backpack Perps",
    shortCode: "BPX",
    tag: "B",
    takerFeeBps: 5.0,
    executionPath: "backpack-solana-clob",
  },
  imperial: {
    id: "imperial",
    name: "Imperial Armada",
    shortCode: "IMP",
    tag: "I",
    takerFeeBps: 1.0,
    executionPath: "imperial-armada-clob",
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
