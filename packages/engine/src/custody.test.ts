import assert from "node:assert/strict";
import test from "node:test";
import { capBreaches, resolveVenueCaps, routeWithinCaps } from "./custody.js";
import { ALL_VENUES, type VenueId } from "./types.js";

const zero = Object.fromEntries(ALL_VENUES.map((v) => [v, 0])) as Record<VenueId, number>;

test("live mode disables every venue until its cap is set", () => {
  const caps = resolveVenueCaps({ PRIME_EXECUTION_MODE: "live", PRIME_VENUE_CAPS_USD: "pacifica:5000, backpack:2500" });
  assert.equal(caps.pacifica, 5000);
  assert.equal(caps.backpack, 2500);
  assert.equal(caps.phoenix, 0);
  const paper = resolveVenueCaps({});
  assert.equal(paper.jupiter, 250_000);
});

test("cap breaches sum legs per venue against remaining headroom", () => {
  const caps = { ...zero, pacifica: 1000, backpack: 1000 };
  const open = { ...zero, pacifica: 600 };
  const b = capBreaches(
    [
      { venue: "pacifica", notionalUsd: 300 },
      { venue: "pacifica", notionalUsd: 200 },
      { venue: "backpack", notionalUsd: 900 },
    ],
    open,
    caps
  );
  assert.deepEqual(b, [{ venue: "pacifica", headroomUsd: 400, requestedUsd: 500 }]);
});

test("routing drops capped venues and re-routes", () => {
  const caps = { ...zero, pacifica: 100, backpack: 10_000 };
  const calls: VenueId[][] = [];
  const { route, excluded } = routeWithinCaps(
    ["pacifica", "backpack", "phoenix"],
    (allowed) => {
      calls.push(allowed);
      return { legs: allowed.map((v) => ({ venue: v, notionalUsd: 500 / allowed.length })) };
    },
    zero,
    caps
  );
  assert.deepEqual(calls[0], ["pacifica", "backpack"]); // phoenix has no cap at all
  assert.deepEqual(route?.legs.map((l) => l.venue), ["backpack"]);
  assert.deepEqual(excluded.sort(), ["pacifica", "phoenix"]);
});
