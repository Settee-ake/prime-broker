import { resolveAuthMode } from "./authMiddleware.js";
import { resolveVenueCaps } from "./custody.js";
import type { VenueId } from "./types.js";

/**
 * Where orders go.
 *
 *   paper (default): every venue leg is filled against the live consolidated book in the
 *                    Prime ledger only. Nothing is sent to any exchange.
 *   live:            legs are sent to venues that have a working order connector and keys
 *                    (Pacifica, Backpack). Requires PRIME_EXECUTION_MODE=live AND
 *                    PRIME_AUTH_MODE=enforce, so anonymous visitors can never spend real money.
 *                    Each order is capped by PRIME_LIVE_MAX_NOTIONAL_USD (default $250), each
 *                    venue by its PRIME_VENUE_CAPS_USD exposure cap, and a fixed keeper key
 *                    (SOLANA_KEEPER_SECRET_KEY) must be set so on-chain attestations are signed
 *                    by the key the vault trusts.
 */
export type ExecutionMode = "paper" | "live";

export interface ExecutionPolicy {
  mode: ExecutionMode;
  /** Why live was requested but not enabled (shown on /api/health). */
  liveBlockedReason?: string;
  liveVenues: VenueId[];
  maxLiveNotionalUsd: number;
}

export function liveConnectorVenues(env: NodeJS.ProcessEnv = process.env): VenueId[] {
  const v: VenueId[] = [];
  if (env.PACIFICA_ACCOUNT && env.PACIFICA_AGENT_PRIVATE_KEY) v.push("pacifica");
  if (env.BACKPACK_API_KEY && env.BACKPACK_API_SECRET) v.push("backpack");
  return v;
}

export function resolveExecutionPolicy(env: NodeJS.ProcessEnv = process.env): ExecutionPolicy {
  const maxLiveNotionalUsd = Number(env.PRIME_LIVE_MAX_NOTIONAL_USD ?? 250) || 250;
  const liveVenues = liveConnectorVenues(env);
  const requested = (env.PRIME_EXECUTION_MODE ?? "paper").trim().toLowerCase();
  if (requested !== "live") {
    return { mode: "paper", liveVenues, maxLiveNotionalUsd };
  }
  if (resolveAuthMode(env) !== "enforce") {
    return {
      mode: "paper",
      liveBlockedReason: "PRIME_EXECUTION_MODE=live needs PRIME_AUTH_MODE=enforce (signed-in users only)",
      liveVenues,
      maxLiveNotionalUsd,
    };
  }
  if (liveVenues.length === 0) {
    return {
      mode: "paper",
      liveBlockedReason: "No venue has live order keys (Pacifica or Backpack)",
      liveVenues,
      maxLiveNotionalUsd,
    };
  }
  if (!env.SOLANA_KEEPER_SECRET_KEY && !env.SOLANA_KEYPAIR_PATH) {
    return {
      mode: "paper",
      liveBlockedReason: "Live mode needs a fixed keeper key (SOLANA_KEEPER_SECRET_KEY)",
      liveVenues,
      maxLiveNotionalUsd,
    };
  }
  const caps = resolveVenueCaps(env);
  const cappedLive = liveVenues.filter((v) => caps[v] > 0);
  if (cappedLive.length === 0) {
    return {
      mode: "paper",
      liveBlockedReason: "Set an exposure cap for at least one live venue (PRIME_VENUE_CAPS_USD)",
      liveVenues,
      maxLiveNotionalUsd,
    };
  }
  return { mode: "live", liveVenues: cappedLive, maxLiveNotionalUsd };
}

/** Venues an order may route to under the policy: in live mode only venues we can really trade. */
export function routableVenues(policy: ExecutionPolicy, requested: VenueId[]): VenueId[] {
  if (policy.mode === "paper") return requested;
  return requested.filter((v) => policy.liveVenues.includes(v));
}
