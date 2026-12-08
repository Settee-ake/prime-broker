/**
 * Custody map + per-venue exposure caps.
 *
 * A prime broker's real risk is counterparty risk: how much of clients' money sits
 * where, and under whose keys. Every venue gets a custody profile and a cap on the
 * open notional the broker may hold there. Routing never sends a leg past a cap.
 *
 * Caps come from PRIME_VENUE_CAPS_USD, e.g. "pacifica:5000,backpack:5000,phoenix:2000".
 * Unlisted venues default to $250k in paper mode and $0 (disabled) in live mode, so a
 * venue only carries real money once someone sets its cap on purpose.
 */
import { ALL_VENUES, type VenueId } from "./types.js";

export type CustodyKind = "onchain_program" | "onchain_account" | "venue_subaccount" | "exchange_account";

export interface CustodyProfile {
  kind: CustodyKind;
  /** Where client collateral backing positions on this venue actually sits. */
  heldIn: string;
  /** Who can move it. */
  controlledBy: string;
  /** Can the broker's trading key withdraw funds? (false = trade-only delegate) */
  tradingKeyCanWithdraw: boolean;
}

export const VENUE_CUSTODY: Record<VenueId, CustodyProfile> = {
  phoenix: {
    kind: "onchain_program",
    heldIn: "Phoenix market seat owned by the Prime Vault PDA",
    controlledBy: "prime-vault program (PDA signs CPI)",
    tradingKeyCanWithdraw: false,
  },
  pacifica: {
    kind: "venue_subaccount",
    heldIn: "Pacifica omnibus account",
    controlledBy: "Broker main wallet; API agent key trades only",
    tradingKeyCanWithdraw: false,
  },
  backpack: {
    kind: "exchange_account",
    heldIn: "Backpack exchange account (custodial)",
    controlledBy: "Backpack; broker API key (withdrawals disabled on key)",
    tradingKeyCanWithdraw: false,
  },
  imperial: {
    kind: "venue_subaccount",
    heldIn: "Imperial Armada omnibus account",
    controlledBy: "Broker main wallet",
    tradingKeyCanWithdraw: false,
  },
  bullet: {
    kind: "venue_subaccount",
    heldIn: "Bullet account on the Bullet network extension",
    controlledBy: "Broker main wallet; ed25519 delegate trades only",
    tradingKeyCanWithdraw: false,
  },
  velocity: {
    kind: "onchain_account",
    heldIn: "Velocity sub-account (Drift-style user account)",
    controlledBy: "Broker authority; delegate trades only",
    tradingKeyCanWithdraw: false,
  },
  jupiter: {
    kind: "onchain_account",
    heldIn: "Jupiter Perps position accounts (JLP pool counterparty)",
    controlledBy: "Broker keeper wallet",
    tradingKeyCanWithdraw: true,
  },
  gmtrade: {
    kind: "onchain_account",
    heldIn: "GMTrade position accounts (GM pool counterparty)",
    controlledBy: "Broker keeper wallet",
    tradingKeyCanWithdraw: true,
  },
};

export function resolveVenueCaps(
  env: NodeJS.ProcessEnv = process.env
): Record<VenueId, number> {
  const live = env.PRIME_EXECUTION_MODE === "live";
  const fallback = live ? 0 : 250_000;
  const caps = Object.fromEntries(ALL_VENUES.map((v) => [v, fallback])) as Record<VenueId, number>;
  for (const part of (env.PRIME_VENUE_CAPS_USD ?? "").split(",")) {
    const [venue, amount] = part.split(":").map((s) => s.trim());
    const n = Number(amount);
    if (ALL_VENUES.includes(venue as VenueId) && Number.isFinite(n) && n >= 0) {
      caps[venue as VenueId] = n;
    }
  }
  return caps;
}

export interface CapCheckLeg {
  venue: VenueId;
  notionalUsd: number;
}

/** Venues whose cap this set of legs would breach, given current open notional per venue. */
export function capBreaches(
  legs: CapCheckLeg[],
  openNotional: Record<VenueId, number>,
  caps: Record<VenueId, number>
): Array<{ venue: VenueId; headroomUsd: number; requestedUsd: number }> {
  const added = new Map<VenueId, number>();
  for (const l of legs) added.set(l.venue, (added.get(l.venue) ?? 0) + l.notionalUsd);
  const out: Array<{ venue: VenueId; headroomUsd: number; requestedUsd: number }> = [];
  for (const [venue, requestedUsd] of added) {
    const headroomUsd = Math.max(0, caps[venue] - (openNotional[venue] ?? 0));
    if (requestedUsd > headroomUsd + 1e-6) out.push({ venue, headroomUsd, requestedUsd });
  }
  return out;
}

/**
 * Re-routes around capped venues: drops any venue a route would push past its cap and
 * routes again, until the route fits or no venues are left.
 */
export function routeWithinCaps<R extends { legs: CapCheckLeg[] }>(
  venues: VenueId[],
  route: (allowed: VenueId[]) => R,
  openNotional: Record<VenueId, number>,
  caps: Record<VenueId, number>
): { route: R | null; excluded: VenueId[] } {
  let allowed = venues.filter((v) => caps[v] - (openNotional[v] ?? 0) > 0);
  const excluded = venues.filter((v) => !allowed.includes(v));
  while (allowed.length > 0) {
    const r = route(allowed);
    const breaches = capBreaches(r.legs, openNotional, caps);
    if (breaches.length === 0) return { route: r, excluded };
    for (const b of breaches) excluded.push(b.venue);
    allowed = allowed.filter((v) => !breaches.some((b) => b.venue === v));
  }
  return { route: null, excluded };
}
