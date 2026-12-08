import type { NextFunction, Request, Response } from "express";
import {
  resolvePrivyIdentity,
  verifyPrivyAuthHeader,
  type PrivyIdentity,
  type PrivySolanaWallet,
  type VerifiedPrivySession,
} from "./auth.js";

/**
 * Write-route auth policy.
 *
 * PRIME_AUTH_MODE:
 *   - "enforce": every mutating /api route needs a valid Privy access token
 *                (`Authorization: Bearer <jwt>`), and the `owner` in the request
 *                must be one of the caller's Privy-linked Solana wallets (embedded
 *                or external). Wallets are resolved from the `privy-id-token`
 *                header or, failing that, the Privy API (PRIVY_APP_SECRET).
 *   - "demo":    guest writes are allowed (hackathon judge mode). A caller that
 *                IS signed in is still bound to their own wallets whenever the
 *                server can resolve them, so nobody can trade another user's book.
 * Default: "enforce" when a Privy App ID is configured, otherwise "demo".
 */
export type AuthMode = "enforce" | "demo";

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const raw = (env.PRIME_AUTH_MODE ?? "").trim().toLowerCase();
  if (raw === "enforce" || raw === "demo") return raw;
  return env.PRIVY_APP_ID || env.VITE_PRIVY_APP_ID ? "enforce" : "demo";
}

/** Mutating routes that don't change any ledger (pure simulation, unsigned tx builders, RPC relay). */
export const READ_ONLY_POST_ROUTES = new Set<string>([
  "/api/stress-test",
  "/api/tx/build-deposit",
  "/api/vault/build-tx",
  "/api/solana-rpc",
]);

/** Routes that act on the whole book (keeper / treasury ops) rather than one owner. */
export const OPERATOR_ROUTES = new Set<string>([
  "/api/prime/rebalance-treasury",
  "/api/prime/liquidate",
  "/api/prime/test-leg-risk",
]);

export interface AuthedRequest extends Request {
  primeSession?: VerifiedPrivySession;
  /** The caller's Privy identity, when it was resolved. */
  primeIdentity?: PrivyIdentity;
  /** The wallet the request acts for, once bound to the caller. */
  primeWallet?: PrivySolanaWallet;
}

function operatorTokenOk(req: Request): boolean {
  const expected = process.env.PRIME_OPERATOR_TOKEN;
  if (!expected) return false;
  return req.headers["x-prime-operator-token"] === expected;
}

export function identityTokenOf(req: Request): string | undefined {
  const h = req.headers["privy-id-token"];
  const v = Array.isArray(h) ? h[0] : h;
  return v && v.trim() ? v.trim() : undefined;
}

export interface WriteAuthOptions {
  mode?: AuthMode;
  verify?: (authHeader?: string) => Promise<VerifiedPrivySession>;
  resolveIdentity?: typeof resolvePrivyIdentity;
  /** Called after a signed-in caller is bound to `owner` (used to map Privy users to engine accounts). */
  onBound?: (userId: string, wallet: PrivySolanaWallet) => void;
}

/**
 * Express middleware guarding every mutating `/api/*` request.
 */
export function requireWriteAuth(opts: WriteAuthOptions = {}) {
  const verify = opts.verify ?? ((h?: string) => verifyPrivyAuthHeader(h));
  const resolveIdentity = opts.resolveIdentity ?? resolvePrivyIdentity;

  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const mode = opts.mode ?? resolveAuthMode();
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      return next();
    }
    if (!req.path.startsWith("/api/") || READ_ONLY_POST_ROUTES.has(req.path)) {
      return next();
    }

    // Keeper / treasury operations may also be driven by a server-side operator token.
    if (OPERATOR_ROUTES.has(req.path) && operatorTokenOk(req)) {
      return next();
    }

    const session = await verify(req.headers.authorization);
    req.primeSession = session;
    const signedIn = session.authenticated && Boolean(session.userId);

    if (!signedIn) {
      if (mode === "demo") return next();
      return res.status(401).json({
        error: "Sign in required: Privy access token missing or invalid",
        detail: session.error,
      });
    }

    // Book-wide keeper ops: any signed-in user may trigger them (they are permissionless
    // on-chain too); no per-owner binding applies.
    if (OPERATOR_ROUTES.has(req.path)) return next();

    const owner = typeof req.body?.owner === "string" ? req.body.owner.trim() : "";
    if (!owner) {
      if (mode === "demo") return next();
      return res.status(400).json({
        error: "owner (your Solana wallet address) is required when auth is enforced",
      });
    }

    const idToken = identityTokenOf(req);
    let identity: PrivyIdentity | null;
    try {
      identity = await resolveIdentity(session.userId!, { identityToken: idToken });
      // A wallet linked moments ago may not be in a cached lookup yet: retry once, uncached.
      if (identity && !identity.wallets.some((w) => w.address === owner)) {
        identity = await resolveIdentity(session.userId!, { identityToken: idToken, fresh: true });
      }
    } catch (err) {
      return res.status(503).json({
        error: "Could not verify wallet ownership with Privy",
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (!identity) {
      if (mode === "demo") return next();
      return res.status(503).json({
        error:
          "Server cannot verify wallet ownership: set PRIVY_APP_SECRET or enable identity tokens in the Privy dashboard",
      });
    }
    req.primeIdentity = identity;

    const wallet = identity.wallets.find((w) => w.address === owner);
    if (!wallet) {
      return res.status(403).json({
        error: "owner is not a Solana wallet linked to this Privy account",
      });
    }
    req.primeWallet = wallet;
    opts.onBound?.(identity.userId, wallet);
    return next();
  };
}
