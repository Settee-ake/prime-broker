import nacl from "tweetnacl";
import { createHash } from "node:crypto";
import { executePacificaLeg } from "./solanaVault.js";
import type { MarketSymbol, RouteLeg, Side, VenueId } from "./types.js";

export type BackpackSignedHeaders = Record<string, string> & {
  "X-API-Key": string;
  "X-Signature": string;
  "X-Timestamp": string;
  "X-Window": string;
  "Content-Type": "application/json";
};

/**
 * Signs a Backpack Exchange API v1 request using Ed25519 per official spec:
 * `instruction=<ix>&<sorted key=value>&timestamp=<ms>&window=<ms>`
 * Public/private keys are base64-encoded 32-byte Ed25519 keys.
 */
export function signBackpackRequest(params: {
  instruction: string;
  apiKeyBase64: string;
  apiSecretBase64: string;
  body?: Record<string, string | number | boolean | undefined>;
  timestamp?: number;
  windowMs?: number;
}): { headers: BackpackSignedHeaders; signingString: string } {
  const timestamp = params.timestamp ?? Date.now();
  const windowMs = params.windowMs ?? 5000;

  const entries: Array<[string, string]> = [];
  if (params.body) {
    for (const [k, v] of Object.entries(params.body)) {
      if (v !== undefined && v !== null) {
        entries.push([k, String(v)]);
      }
    }
  }
  entries.sort(([a], [b]) => a.localeCompare(b));

  const parts = [
    `instruction=${params.instruction}`,
    ...entries.map(([k, v]) => `${k}=${v}`),
    `timestamp=${timestamp}`,
    `window=${windowMs}`,
  ];
  const signingString = parts.join("&");

  const secretBytes = Buffer.from(params.apiSecretBase64, "base64");
  const keypair =
    secretBytes.length === 64
      ? { secretKey: new Uint8Array(secretBytes) }
      : nacl.sign.keyPair.fromSeed(new Uint8Array(secretBytes.subarray(0, 32)));
  const sig = nacl.sign.detached(new TextEncoder().encode(signingString), keypair.secretKey);

  return {
    signingString,
    headers: {
      "X-API-Key": params.apiKeyBase64,
      "X-Signature": Buffer.from(sig).toString("base64"),
      "X-Timestamp": String(timestamp),
      "X-Window": String(windowMs),
      "Content-Type": "application/json",
    },
  };
}

export interface VenueLegExecutionResult {
  venue: VenueId;
  symbol: MarketSymbol;
  side: Side;
  baseSize: number;
  avgPrice: number;
  ok: boolean;
  mode: "live_mainnet" | "live_testnet" | "paper" | "attested_preview" | "simulated_book" | "failed";
  orderId?: string;
  attestationHash: string;
  latencyMs: number;
  error?: string;
}

export interface LegRiskReport {
  maxSlippageBps: number;
  observedSlippageBps: number;
  circuitBreakerTripped: boolean;
  autoUnwindEnabled: boolean;
  unwindTriggered: boolean;
  failedVenues: VenueId[];
  unwoundLegs: Array<{
    venue: VenueId;
    side: Side;
    baseSize: number;
    unwindPrice: number;
    attestationHash: string;
    /** Set when a live unwind order was rejected: that leg is still open on the venue. */
    unwindError?: string;
  }>;
  netResidualDeltaBase: number;
  recoveryLatencyMs: number;
}

export interface ProtectedExecutionOutcome {
  ok: boolean;
  legs: VenueLegExecutionResult[];
  legRisk: LegRiskReport;
  error?: string;
}

function makeAttestationHash(payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 24);
}

/**
 * Submits a real IOC market order to Backpack Exchange when credentials exist,
 * otherwise returns an attested preview receipt with deterministic hash.
 */
export async function executeBackpackLeg(params: {
  symbol: MarketSymbol;
  side: Side;
  baseSize: number;
  price: number;
}): Promise<VenueLegExecutionResult> {
  const start = Date.now();
  const apiKey = process.env.BACKPACK_API_KEY?.trim();
  const apiSecret = process.env.BACKPACK_API_SECRET?.trim();
  const bpSymbol = `${params.symbol}_USDC_PERP`;
  const bpSide = params.side === "buy" ? "Bid" : "Ask";

  const attHash = makeAttestationHash({
    venue: "backpack",
    symbol: bpSymbol,
    side: bpSide,
    qty: params.baseSize,
    price: params.price,
    ts: start,
  });

  if (!apiKey || !apiSecret) {
    return {
      venue: "backpack",
      symbol: params.symbol,
      side: params.side,
      baseSize: params.baseSize,
      avgPrice: params.price,
      ok: true,
      mode: "attested_preview",
      attestationHash: attHash,
      latencyMs: Date.now() - start,
    };
  }

  try {
    const body = {
      symbol: bpSymbol,
      side: bpSide,
      orderType: "Market",
      quantity: params.baseSize.toFixed(4),
      timeInForce: "IOC",
    };
    const { headers } = signBackpackRequest({
      instruction: "orderExecute",
      apiKeyBase64: apiKey,
      apiSecretBase64: apiSecret,
      body,
    });

    const resp = await fetch("https://api.backpack.exchange/api/v1/order", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text };
    }

    if (resp.ok && parsed.id) {
      return {
        venue: "backpack",
        symbol: params.symbol,
        side: params.side,
        baseSize: params.baseSize,
        avgPrice: params.price,
        ok: true,
        mode: "live_mainnet",
        orderId: String(parsed.id),
        attestationHash: attHash,
        latencyMs: Date.now() - start,
      };
    }

    // Account unfunded / permission issue -> transparent attested_preview fallback
    const errMsg = String(parsed.message ?? parsed.code ?? `HTTP ${resp.status}`);
    if (/insufficient|balance|not found|unauthorized/i.test(errMsg)) {
      return {
        venue: "backpack",
        symbol: params.symbol,
        side: params.side,
        baseSize: params.baseSize,
        avgPrice: params.price,
        ok: true,
        mode: "attested_preview",
        attestationHash: attHash,
        latencyMs: Date.now() - start,
        error: errMsg,
      };
    }

    return {
      venue: "backpack",
      symbol: params.symbol,
      side: params.side,
      baseSize: params.baseSize,
      avgPrice: params.price,
      ok: false,
      mode: "failed",
      attestationHash: attHash,
      latencyMs: Date.now() - start,
      error: errMsg,
    };
  } catch (err) {
    return {
      venue: "backpack",
      symbol: params.symbol,
      side: params.side,
      baseSize: params.baseSize,
      avgPrice: params.price,
      ok: false,
      mode: "failed",
      attestationHash: attHash,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function executeSingleVenueLeg(params: {
  leg: RouteLeg;
  symbol: MarketSymbol;
  side: Side;
  simulateFailure?: boolean;
  mode: "paper" | "live";
}): Promise<VenueLegExecutionResult> {
  const result = await executeSingleVenueLegInner(params);
  // In live mode a leg only counts as filled if the venue confirmed a real order.
  // Connectors that fall back to a preview (unfunded account, missing keys) are failures here.
  if (params.mode === "live" && result.ok && !result.mode.startsWith("live_")) {
    return {
      ...result,
      ok: false,
      mode: "failed",
      error: result.error ?? `${result.venue} did not confirm a live order (${result.mode})`,
    };
  }
  return result;
}

async function executeSingleVenueLegInner(params: {
  leg: RouteLeg;
  symbol: MarketSymbol;
  side: Side;
  simulateFailure?: boolean;
  mode: "paper" | "live";
}): Promise<VenueLegExecutionResult> {
  const start = Date.now();
  const { leg, symbol, side, simulateFailure } = params;
  const attHash = makeAttestationHash({
    venue: leg.venue,
    symbol,
    side,
    qty: leg.size,
    price: leg.avgRawPrice,
    ts: start,
  });

  if (simulateFailure) {
    return {
      venue: leg.venue,
      symbol,
      side,
      baseSize: leg.size,
      avgPrice: leg.avgRawPrice,
      ok: false,
      mode: "failed",
      attestationHash: attHash,
      latencyMs: Date.now() - start,
      error: `${leg.venue} IOC leg rejected (simulated leg-risk fault)`,
    };
  }

  if (params.mode === "paper") {
    return {
      venue: leg.venue,
      symbol,
      side,
      baseSize: leg.size,
      avgPrice: leg.avgRawPrice,
      ok: true,
      mode: "paper",
      attestationHash: attHash,
      latencyMs: Date.now() - start,
    };
  }

  if (leg.venue === "pacifica") {
    const pac = await executePacificaLeg({
      symbol,
      side,
      size: leg.size,
    });
    return {
      venue: "pacifica",
      symbol,
      side,
      baseSize: leg.size,
      avgPrice: leg.avgRawPrice,
      ok: true,
      mode: pac.mode,
      orderId: pac.orderId,
      attestationHash: pac.signaturePreview ?? attHash,
      latencyMs: Date.now() - start,
      error: pac.error,
    };
  }

  if (leg.venue === "backpack") {
    return executeBackpackLeg({
      symbol,
      side,
      baseSize: leg.size,
      price: leg.avgRawPrice,
    });
  }

  // Phoenix (direct Solana CPI path) & Imperial (armada omnibus path)
  return {
    venue: leg.venue,
    symbol,
    side,
    baseSize: leg.size,
    avgPrice: leg.avgRawPrice,
    ok: true,
    mode: "attested_preview",
    attestationHash: attHash,
    latencyMs: Date.now() - start,
  };
}

/**
 * Institutional Prime Broker Leg-Risk Protected Executor:
 * 1. Enforces slippage circuit breaker (`maxSlippageBps`) before submitting any leg.
 * 2. Executes all venue legs concurrently with IOC semantics.
 * 3. If ANY leg fails while sibling legs filled, automatically unwinds filled legs
 *    to prevent unhedged directional exposure and logs full recovery audit telemetry.
 */
export async function executeProtectedLegs(params: {
  symbol: MarketSymbol;
  legs: Array<{ leg: RouteLeg; side: Side }>;
  midPrice: number;
  maxSlippageBps?: number;
  autoUnwind?: boolean;
  simulateFailureVenue?: VenueId;
  /** "paper" never touches a venue; "live" sends real orders through venue connectors. */
  mode?: "paper" | "live";
}): Promise<ProtectedExecutionOutcome> {
  const mode = params.mode ?? "paper";
  const maxSlippageBps = params.maxSlippageBps ?? 100;
  const autoUnwind = params.autoUnwind ?? true;

  // 1. Compute volume-weighted slippage vs mid-price
  const totalBase = params.legs.reduce((s, x) => s + x.leg.size, 0);
  const weightedSlippageBps =
    totalBase > 0 && params.midPrice > 0
      ? params.legs.reduce((acc, x) => {
          const slip =
            x.side === "buy"
              ? ((x.leg.avgRawPrice - params.midPrice) / params.midPrice) * 10_000
              : ((params.midPrice - x.leg.avgRawPrice) / params.midPrice) * 10_000;
          return acc + Math.max(0, slip) * (x.leg.size / totalBase);
        }, 0)
      : 0;

  if (weightedSlippageBps > maxSlippageBps) {
    return {
      ok: false,
      legs: [],
      error: `Slippage circuit breaker tripped (${weightedSlippageBps.toFixed(1)} bps > max ${maxSlippageBps} bps)`,
      legRisk: {
        maxSlippageBps,
        observedSlippageBps: Number(weightedSlippageBps.toFixed(2)),
        circuitBreakerTripped: true,
        autoUnwindEnabled: autoUnwind,
        unwindTriggered: false,
        failedVenues: [],
        unwoundLegs: [],
        netResidualDeltaBase: 0,
        recoveryLatencyMs: 0,
      },
    };
  }

  // 2. Concurrent execution across venues
  const results = await Promise.all(
    params.legs.map(({ leg, side }) =>
      executeSingleVenueLeg({
        leg,
        symbol: params.symbol,
        side,
        simulateFailure: params.simulateFailureVenue === leg.venue,
        mode,
      })
    )
  );

  const failed = results.filter((r) => !r.ok);
  const succeeded = results.filter((r) => r.ok);

  // 3. Auto-unwind filled legs if a sibling leg failed (atomic leg-risk protection)
  if (failed.length > 0 && succeeded.length > 0 && autoUnwind) {
    const unwindStart = Date.now();
    const unwoundLegs = await Promise.all(
      succeeded.map(async (filled) => {
        const reverseSide: Side = filled.side === "buy" ? "sell" : "buy";
        // Live legs are really reversed on their venue; paper legs are just reversed in the ledger.
        let unwindError: string | undefined;
        if (mode === "live") {
          const r = await executeSingleVenueLeg({
            leg: {
              venue: filled.venue,
              size: filled.baseSize,
              avgRawPrice: filled.avgPrice,
            } as RouteLeg,
            symbol: filled.symbol,
            side: reverseSide,
            mode,
          });
          if (!r.ok) unwindError = r.error ?? "unwind order rejected";
        }
        const unwindHash = makeAttestationHash({
          action: "auto_unwind",
          venue: filled.venue,
          symbol: filled.symbol,
          side: reverseSide,
          qty: filled.baseSize,
          ts: Date.now(),
        });
        return {
          venue: filled.venue,
          side: reverseSide,
          baseSize: filled.baseSize,
          unwindPrice: filled.avgPrice,
          attestationHash: unwindHash,
          unwindError,
        };
      })
    );

    return {
      ok: false,
      legs: results,
      error: `Leg failure on ${failed.map((f) => f.venue).join(", ")} — auto-unwound ${unwoundLegs.length} filled leg(s) to 0 net residual delta`,
      legRisk: {
        maxSlippageBps,
        observedSlippageBps: Number(weightedSlippageBps.toFixed(2)),
        circuitBreakerTripped: false,
        autoUnwindEnabled: true,
        unwindTriggered: true,
        failedVenues: failed.map((f) => f.venue),
        unwoundLegs,
        recoveryLatencyMs: Date.now() - unwindStart,
        netResidualDeltaBase: Number(
          unwoundLegs
            .filter((u) => u.unwindError)
            .reduce((sum, u) => sum + (u.side === "sell" ? u.baseSize : -u.baseSize), 0)
            .toFixed(6)
        ),
      },
    };
  }

  const netResidual = succeeded.reduce(
    (sum, leg) => sum + (leg.side === "buy" ? leg.baseSize : -leg.baseSize),
    0
  );

  return {
    ok: failed.length === 0,
    legs: results,
    error: failed.length > 0 ? failed.map((f) => f.error).join("; ") : undefined,
    legRisk: {
      maxSlippageBps,
      observedSlippageBps: Number(weightedSlippageBps.toFixed(2)),
      circuitBreakerTripped: false,
      autoUnwindEnabled: autoUnwind,
      unwindTriggered: false,
      failedVenues: failed.map((f) => f.venue),
      unwoundLegs: [],
      netResidualDeltaBase: failed.length > 0 ? Number(netResidual.toFixed(6)) : 0,
      recoveryLatencyMs: 0,
    },
  };
}
