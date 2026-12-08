import assert from "node:assert/strict";
import test from "node:test";

import { mergeUnifiedBook } from "./book.js";
import { computeMarginSummary, createEmptyPositions } from "./margin.js";
import { computeSmartRoute, savingsReceipt } from "./router.js";
import {
  VENUE_TAKER_FEE_BPS,
  type VenueBookSnapshot,
  type VenueId,
} from "./types.js";

function makeSnapshot(
  venue: VenueId,
  bids: [number, number][],
  asks: [number, number][]
): VenueBookSnapshot {
  const feeMult = VENUE_TAKER_FEE_BPS[venue] / 10_000;
  return {
    venue,
    symbol: "SOL",
    bids: bids.map(([price, size]) => ({
      price,
      size,
      venue,
      effectivePrice: price * (1 - feeMult),
    })),
    asks: asks.map(([price, size]) => ({
      price,
      size,
      venue,
      effectivePrice: price * (1 + feeMult),
    })),
    bestBid: bids[0]?.[0] ?? null,
    bestAsk: asks[0]?.[0] ?? null,
    slotOrSeq: 1,
    latencyMs: 50,
    updatedAt: Date.now(),
    healthy: true,
  };
}

test("Smart Order Router splits large buy across Phoenix and Pacifica for better effective price", () => {
  const phoenix = makeSnapshot(
    "phoenix",
    [[60.0, 50]],
    [
      [60.05, 40],
      [60.25, 200],
    ]
  );
  const pacifica = makeSnapshot(
    "pacifica",
    [[60.01, 50]],
    [
      [60.08, 60],
      [60.3, 200],
    ]
  );

  const unified = mergeUnifiedBook("SOL", phoenix, pacifica);
  const plan = computeSmartRoute(unified, "buy", 100);

  assert.equal(plan.filledSize, 100);
  assert.equal(plan.legs.length, 2);
  const phxLeg = plan.legs.find((l) => l.venue === "phoenix")!;
  const pacLeg = plan.legs.find((l) => l.venue === "pacifica")!;
  assert.equal(phxLeg.size, 40);
  assert.equal(pacLeg.size, 60);
  assert.ok(
    plan.savingsVsBestSingleBps > 0,
    `Expected positive savings vs single venue, got ${plan.savingsVsBestSingleBps}`
  );
});

test("Cross-venue net-delta margin engine matches on-chain Rust math (92.5% savings on delta-neutral hedge)", () => {
  const positions = createEmptyPositions();
  positions.SOL.phoenixBase = 100;
  positions.SOL.phoenixEntry = 60;
  positions.SOL.pacificaBase = -100;
  positions.SOL.pacificaEntry = 60;

  const summary = computeMarginSummary(5_000, 0, positions, { SOL: 60 });

  assert.equal(summary.grossNotionalUsd, 12_000);
  assert.equal(summary.netNotionalUsd, 0);
  assert.equal(summary.hedgedNotionalUsd, 6_000);
  assert.equal(summary.isolatedInitialMarginUsd, 1_200);
  assert.equal(summary.unifiedInitialMarginUsd, 90);
  assert.equal(summary.capitalSavedUsd, 1_110);
  assert.equal(summary.capitalSavedPct, 92.5);
  assert.equal(summary.isLiquidatable, false);
});

test("4-venue Smart Order Router splits across Phoenix, Pacifica, Backpack, and Imperial", () => {
  const phoenix = makeSnapshot("phoenix", [[60.0, 50]], [[60.05, 25], [60.5, 200]]);
  const pacifica = makeSnapshot("pacifica", [[60.01, 50]], [[60.06, 25], [60.5, 200]]);
  const backpack = makeSnapshot("backpack", [[60.02, 50]], [[60.04, 25], [60.5, 200]]);
  const imperial = makeSnapshot("imperial", [[60.03, 50]], [[60.02, 25], [60.5, 200]]);

  const unified = mergeUnifiedBook("SOL", phoenix, pacifica, backpack, imperial);
  const plan = computeSmartRoute(unified, "buy", 100);

  assert.equal(plan.filledSize, 100);
  assert.equal(plan.legs.length, 4);
  for (const v of ["phoenix", "pacifica", "backpack", "imperial"] as const) {
    const leg = plan.legs.find((l) => l.venue === v);
    assert.ok(leg, `Expected leg for ${v}`);
    assert.equal(leg.size, 25);
  }
  assert.ok(plan.savingsVsBestSingleBps > 0);
});

test("4-venue cross-venue margin netting unlocks 92.5% margin across Backpack + Imperial", () => {
  const positions = createEmptyPositions();
  positions.SOL.backpackBase = 50;
  positions.SOL.backpackEntry = 60;
  positions.SOL.imperialBase = -50;
  positions.SOL.imperialEntry = 60;

  const summary = computeMarginSummary(5_000, 0, positions, { SOL: 60 });
  assert.equal(summary.grossNotionalUsd, 6_000);
  assert.equal(summary.netNotionalUsd, 0);
  assert.equal(summary.hedgedNotionalUsd, 3_000);
  assert.equal(summary.capitalSavedPct, 92.5);
});

test("savings receipt names the best single venue and flags sizes no venue can fill alone", () => {
  const phoenix = makeSnapshot("phoenix", [[60.0, 50]], [[60.05, 40], [60.25, 200]]);
  const pacifica = makeSnapshot("pacifica", [[60.01, 50]], [[60.08, 60], [60.3, 200]]);
  const unified = mergeUnifiedBook("SOL", phoenix, pacifica);

  const r = savingsReceipt(computeSmartRoute(unified, "buy", 100));
  assert.ok(r.bestSingleVenue === "phoenix" || r.bestSingleVenue === "pacifica");
  assert.ok(r.savedBps > 0 && r.savedUsd > 0);
  assert.equal(r.venuesUsed, 2);
  assert.equal(r.noSingleVenueCouldFill, false);

  const huge = savingsReceipt(computeSmartRoute(unified, "buy", 400));
  assert.equal(huge.bestSingleVenue, null);
  assert.equal(huge.noSingleVenueCouldFill, true);
});
