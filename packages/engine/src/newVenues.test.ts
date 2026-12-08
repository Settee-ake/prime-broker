import assert from "node:assert/strict";
import test from "node:test";

import { mergeUnifiedBook, emptyVenueBook } from "./book.js";
import { fetchBulletBook } from "./feeds/bullet.js";
import { fetchGmtradeBook } from "./feeds/gmtrade.js";
import { fetchJupiterBook } from "./feeds/jupiter.js";
import { fetchVelocityBook } from "./feeds/velocity.js";
import { computeMarginSummary, createEmptyPositions, setVenueLeg } from "./margin.js";
import { computeSmartRoute } from "./router.js";
import { TOKEN_MAP } from "./tokens.js";

type Handler = (url: string) => unknown;

async function withMockFetch<T>(handler: Handler, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = handler(url);
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("Bullet FAPI depth parses into a fee-adjusted CLOB snapshot", async () => {
  const snap = await withMockFetch(
    (url) =>
      url.includes("/fapi/v1/depth?symbol=SOL-USD")
        ? { bids: [["60.517", "8.96"], ["60.515", "12.8"]], asks: [["60.518", "18.04"]] }
        : undefined,
    () => fetchBulletBook("SOL", 20)
  );
  assert.equal(snap.venue, "bullet");
  assert.equal(snap.healthy, true);
  assert.equal(snap.bestBid, 60.517);
  assert.equal(snap.bestAsk, 60.518);
  assert.equal(snap.bids.length, 2);
});

test("Velocity DLOB L2 descales 1e6 prices and 1e9 sizes", async () => {
  const snap = await withMockFetch(
    (url) =>
      url.includes("/l2?marketName=SOL-PERP")
        ? {
            bids: [{ price: "60492000", size: "4130000000" }],
            asks: [{ price: "60670000", size: "12390000000" }],
          }
        : undefined,
    () => fetchVelocityBook("SOL", 20)
  );
  assert.equal(snap.healthy, true);
  assert.equal(snap.bestBid, 60.492);
  assert.equal(snap.bestAsk, 60.67);
  assert.equal(snap.bids[0].size, 4.13);
  assert.ok(snap.asks[0].effectivePrice > snap.asks[0].price);
});

test("Jupiter Perps oracle pool becomes a ladder with rising fee + impact", async () => {
  const snap = await withMockFetch((url) => {
    if (url.includes("/v1/market-stats")) return { price: "60.5" };
    if (url.includes("/v1/pool-info"))
      return {
        longAvailableLiquidity: "1000000",
        shortAvailableLiquidity: "500000",
        openFeePercent: "0.06",
        maxPriceImpactFeePercent: "0.94",
      };
    return undefined;
  }, () => fetchJupiterBook("SOL", 8));
  assert.equal(snap.healthy, true);
  assert.equal(snap.bestBid, 60.5);
  assert.equal(snap.bestAsk, 60.5);
  // Ask depth is capped by long liquidity, bid depth by short liquidity.
  const askNotional = snap.asks.reduce((s, l) => s + l.size * l.price, 0);
  const bidNotional = snap.bids.reduce((s, l) => s + l.size * l.price, 0);
  assert.ok(Math.abs(askNotional - 1_000_000) < 1);
  assert.ok(Math.abs(bidNotional - 500_000) < 1);
  // Effective price worsens monotonically with size and always includes the 6 bps fee.
  assert.ok(snap.asks[0].effectivePrice >= 60.5 * 1.0006);
  for (let i = 1; i < snap.asks.length; i++) {
    assert.ok(snap.asks[i].effectivePrice > snap.asks[i - 1].effectivePrice);
  }
});

test("Jupiter Perps is skipped for markets it does not list", async () => {
  const snap = await withMockFetch(() => undefined, () => fetchJupiterBook("DOGE", 8));
  assert.equal(snap.healthy, false);
});

test("GMTrade calibrates fixed-point ticker prices against candles", async () => {
  const snap = await withMockFetch((url) => {
    if (url.includes("/cache/prices/tickers"))
      return [
        { tokenAddress: "So1Zu", tokenSymbol: "SOL", minPrice: "60276796699873063125000", maxPrice: "60284115376228114375000", updatedAt: 1 },
      ];
    if (url.includes("/v2/cache/prices/candles?tokenSymbol=SOL"))
      return { candles: [[1, 60.4, 60.4, 60.2, 60.27]] };
    return undefined;
  }, () => fetchGmtradeBook("SOL", 8));
  assert.equal(snap.healthy, true);
  assert.ok(Math.abs((snap.bestBid ?? 0) - 60.2768) < 0.001);
  assert.ok(Math.abs((snap.bestAsk ?? 0) - 60.2841) < 0.001);
});

test("8-venue router fills on the newer venues when they are cheapest", () => {
  const lvl = (venue: "bullet" | "phoenix", price: number, size: number) => ({
    price,
    size,
    venue,
    effectivePrice: price,
  });
  const phoenix = { ...emptyVenueBook("phoenix", "SOL"), asks: [lvl("phoenix", 60.6, 100)], bids: [lvl("phoenix", 60.4, 100)], healthy: true };
  const bullet = { ...emptyVenueBook("bullet", "SOL"), asks: [lvl("bullet", 60.5, 10)], bids: [lvl("bullet", 60.45, 10)], healthy: true };
  const book = mergeUnifiedBook(
    "SOL",
    phoenix,
    emptyVenueBook("pacifica", "SOL"),
    emptyVenueBook("backpack", "SOL"),
    emptyVenueBook("imperial", "SOL"),
    32,
    { bullet }
  );
  assert.ok(book.venues.bullet.healthy);
  assert.ok(book.venues.gmtrade);
  const plan = computeSmartRoute(book, "buy", 15);
  const bulletLeg = plan.legs.find((l) => l.venue === "bullet");
  assert.equal(bulletLeg?.size, 10);
  assert.equal(plan.legs.find((l) => l.venue === "phoenix")?.size, 5);
});

test("cross-venue margin nets a Bullet long against a Jupiter short", () => {
  const positions = createEmptyPositions();
  setVenueLeg(positions.SOL, "bullet", 100, 60);
  setVenueLeg(positions.SOL, "jupiter", -100, 60);
  const m = computeMarginSummary(10_000, 0, positions, { SOL: 60 });
  assert.equal(positions.SOL.netBase, 0);
  assert.equal(m.netNotionalUsd, 0);
  assert.equal(m.hedgedNotionalUsd, 6_000);
  assert.ok(m.unifiedInitialMarginUsd < m.isolatedInitialMarginUsd);
});

test("token registry lists newer venues only where they trade", () => {
  assert.ok(TOKEN_MAP.SOL.venues.includes("jupiter"));
  assert.ok(TOKEN_MAP.SOL.venues.includes("bullet"));
  assert.ok(!TOKEN_MAP.JUP.venues.includes("jupiter"));
  assert.ok(!TOKEN_MAP.CRV.venues.includes("gmtrade"));
});
