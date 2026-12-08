import type { MarketSymbol, VenueId } from "../types.js";

/**
 * Which of our supported markets each newer venue actually lists (checked
 * against each venue's live market list, Dec 2026). The original four venues
 * are assumed to list every supported market, as before.
 * Sources: Bullet /fapi/v1/exchangeInfo, Velocity /stats/markets,
 * Jupiter Perps custodies, GMTrade /cache/prices/tickers.
 */
export const VENUE_LISTINGS: Partial<Record<VenueId, ReadonlySet<MarketSymbol>>> = {
  bullet: new Set<MarketSymbol>([
    "SOL", "BTC", "ETH", "HYPE", "TAO", "XRP", "UNI", "NEAR", "PUMP", "DOGE", "ENA",
  ]),
  velocity: new Set<MarketSymbol>(["SOL", "BTC", "ETH", "HYPE"]),
  jupiter: new Set<MarketSymbol>(["SOL", "BTC", "ETH"]),
  gmtrade: new Set<MarketSymbol>([
    "SOL", "BTC", "ETH", "HYPE", "SUI", "AAVE", "DOGE", "XRP", "AVAX", "BNB", "LINK",
    "ADA", "ARB", "LTC", "NEAR", "UNI", "ENA", "TAO", "WLD", "PUMP", "FARTCOIN",
  ]),
};

export function venueListsMarket(venue: VenueId, symbol: MarketSymbol): boolean {
  const set = VENUE_LISTINGS[venue];
  return set ? set.has(symbol) : true;
}
