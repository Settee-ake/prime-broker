import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveExecutionPolicy, routableVenues } from "./executionPolicy.js";

const keys = { PACIFICA_ACCOUNT: "acct", PACIFICA_AGENT_PRIVATE_KEY: "k" };

test("paper is the default even when venue keys exist", () => {
  const p = resolveExecutionPolicy({ ...keys });
  assert.equal(p.mode, "paper");
  assert.deepEqual(p.liveVenues, ["pacifica"]);
});

test("live is refused without enforced auth", () => {
  const p = resolveExecutionPolicy({ ...keys, PRIME_EXECUTION_MODE: "live", PRIME_AUTH_MODE: "demo" });
  assert.equal(p.mode, "paper");
  assert.match(p.liveBlockedReason ?? "", /enforce/);
});

test("live with auth routes only to venues with live connectors and caps notional", () => {
  const p = resolveExecutionPolicy({
    ...keys,
    PRIME_EXECUTION_MODE: "live",
    PRIME_AUTH_MODE: "enforce",
    PRIME_LIVE_MAX_NOTIONAL_USD: "100",
    SOLANA_KEEPER_SECRET_KEY: "[1,2,3]",
    PRIME_VENUE_CAPS_USD: "pacifica:1000",
  });
  assert.equal(p.mode, "live");
  assert.equal(p.maxLiveNotionalUsd, 100);
  assert.deepEqual(routableVenues(p, ["phoenix", "pacifica", "backpack", "imperial"]), ["pacifica"]);
});

test("live is refused without a keeper key or a venue cap", () => {
  const base = { ...keys, PRIME_EXECUTION_MODE: "live", PRIME_AUTH_MODE: "enforce" };
  assert.match(resolveExecutionPolicy(base).liveBlockedReason ?? "", /keeper/);
  const noCap = resolveExecutionPolicy({ ...base, SOLANA_KEEPER_SECRET_KEY: "[1]" });
  assert.equal(noCap.mode, "paper");
  assert.match(noCap.liveBlockedReason ?? "", /PRIME_VENUE_CAPS_USD/);
});
