import test from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import { executeProtectedLegs, signBackpackRequest } from "./execution.js";
import type { RouteLeg } from "./types.js";

test("Backpack ED25519 request signer produces verifiable signature & canonical query string", () => {
  const kp = nacl.sign.keyPair();
  const apiKeyBase64 = Buffer.from(kp.publicKey).toString("base64");
  const apiSecretBase64 = Buffer.from(kp.secretKey.subarray(0, 32)).toString("base64");

  const { headers, signingString } = signBackpackRequest({
    instruction: "orderExecute",
    apiKeyBase64,
    apiSecretBase64,
    timestamp: 1700000000000,
    windowMs: 5000,
    body: {
      symbol: "SOL_USDC_PERP",
      side: "Bid",
      orderType: "Market",
      quantity: "10.0000",
    },
  });

  assert.equal(
    signingString,
    "instruction=orderExecute&orderType=Market&quantity=10.0000&side=Bid&symbol=SOL_USDC_PERP&timestamp=1700000000000&window=5000"
  );
  const sigBytes = new Uint8Array(Buffer.from(headers["X-Signature"], "base64"));
  const valid = nacl.sign.detached.verify(
    new TextEncoder().encode(signingString),
    sigBytes,
    kp.publicKey
  );
  assert.equal(valid, true);
});

test("Slippage circuit breaker rejects execution before hitting venues when slippage exceeds limit", async () => {
  const leg: RouteLeg = {
    venue: "phoenix",
    side: "buy",
    size: 50,
    notionalUsd: 5250,
    avgRawPrice: 105, // 500 bps above $100 mid
    avgEffectivePrice: 105.02,
    feeBps: 2,
    feeUsd: 1.05,
    sharePct: 100,
    executionPath: "solana-pinocchio-cpi",
  };

  const outcome = await executeProtectedLegs({
    symbol: "SOL",
    legs: [{ leg, side: "buy" }],
    midPrice: 100,
    maxSlippageBps: 50,
  });

  assert.equal(outcome.ok, false);
  assert.equal(outcome.legRisk.circuitBreakerTripped, true);
  assert.equal(outcome.legs.length, 0);
});

test("Auto-unwind leg-risk protection reverses filled Phoenix leg when Pacifica leg rejects", async () => {
  const legA: RouteLeg = {
    venue: "phoenix",
    side: "buy",
    size: 100,
    notionalUsd: 10000,
    avgRawPrice: 100.02,
    avgEffectivePrice: 100.04,
    feeBps: 2,
    feeUsd: 2,
    sharePct: 50,
    executionPath: "solana-pinocchio-cpi",
  };
  const legB: RouteLeg = {
    venue: "pacifica",
    side: "sell",
    size: 100,
    notionalUsd: 10000,
    avgRawPrice: 99.98,
    avgEffectivePrice: 99.94,
    feeBps: 4,
    feeUsd: 4,
    sharePct: 50,
    executionPath: "pacifica-agent-key-omnibus",
  };

  const outcome = await executeProtectedLegs({
    symbol: "SOL",
    legs: [
      { leg: legA, side: "buy" },
      { leg: legB, side: "sell" },
    ],
    midPrice: 100,
    maxSlippageBps: 50,
    autoUnwind: true,
    simulateFailureVenue: "pacifica",
  });

  assert.equal(outcome.ok, false);
  assert.equal(outcome.legRisk.unwindTriggered, true);
  assert.deepEqual(outcome.legRisk.failedVenues, ["pacifica"]);
  assert.equal(outcome.legRisk.unwoundLegs.length, 1);
  assert.equal(outcome.legRisk.unwoundLegs[0].venue, "phoenix");
  assert.equal(outcome.legRisk.unwoundLegs[0].side, "sell");
  assert.equal(outcome.legRisk.netResidualDeltaBase, 0);
});
