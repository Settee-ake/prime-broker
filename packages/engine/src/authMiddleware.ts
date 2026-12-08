import type { NextFunction, Request, Response } from "express";
import { verifyPrivyAuthHeader, type VerifiedPrivySession } from "./auth.js";

/**
 * Write-route auth policy.
 *
 * PRIME_AUTH_MODE:
 *   - "enforce": every mutating /api route needs a valid Privy access token
 *                (`Authorization: Bearer <jwt>`). When PRIVY_APP_SECRET is set,
 *                the `owner` in the request must also be one of the caller's
 *                Privy-linked Solana wallets.
 *   - "demo":    guest/demo writes are allowed (hackathon judge mode); valid tokens
 *                are still verified and attached to the request.
 * Default: "enforce" when a Privy App ID is configured, otherwise "demo".
 */
export type AuthMode = "enforce" | "demo";

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const raw = (env.PRIME_AUTH_MODE ?? "").trim().toLowerCase();
  if (raw === "enforce" || raw === "demo") return raw;
  return env.PRIVY_APP_ID || env.VITE_PRIVY_APP_ID ? "enforce" : "demo";
}

/** Mutating routes that don't change any ledger (pure simulation or unsigned tx builders). */
export const READ_ONLY_POST_ROUTES = new Set<string>([
  "/api/stress-test",
  "/api/tx/build-deposit",
  "/api/vault/build-tx",
]);

/** Routes that act on the whole book (keeper / treasury ops) rather than one owner. */
export const OPERATOR_ROUTES = new Set<string>([
  "/api/prime/rebalance-treasury",
  "/api/prime/liquidate",
  "/api/prime/test-leg-risk",
]);

interface WalletCacheEntry {
  wallets: string[];
  fetchedAt: number;
}
const walletCache = new Map<string, WalletCacheEntry>();
const WALLET_TTL_MS = 5 * 60_000;

/** Fetches the caller's Privy-linked Solana wallets via the Privy server API (needs PRIVY_APP_SECRET). */
export async function fetchPrivySolanaWallets(userId: string): Promise<string[] | null> {
  const appId = process.env.PRIVY_APP_ID || process.env.VITE_PRIVY_APP_ID;
  const secret = process.env.PRIVY_APP_SECRET;
  if (!appId || !secret) return null;
  const cached = walletCache.get(userId);
  if (cached && Date.now() - cached.fetchedAt < WALLET_TTL_MS) return cached.wallets;

  const resp = await fetch(
    `https://auth.privy.io/api/v1/users/${encodeURIComponent(userId)}`,
    {
      headers: {
        authorization: `Basic ${Buffer.from(`${appId}:${secret}`).toString("base64")}`,
        "privy-app-id": appId,
      },
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!resp.ok) throw new Error(`Privy user lookup HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    linked_accounts?: Array<{ type?: string; chain_type?: string; address?: string }>;
  };
  const wallets = (data.linked_accounts ?? [])
    .filter((a) => a.type === "wallet" && a.chain_type === "solana" && a.address)
    .map((a) => a.address as string);
  walletCache.set(userId, { wallets, fetchedAt: Date.now() });
  return wallets;
}

export interface AuthedRequest extends Request {
  primeSession?: VerifiedPrivySession;
}

function operatorTokenOk(req: Request): boolean {
  const expected = process.env.PRIME_OPERATOR_TOKEN;
  if (!expected) return false;
  return req.headers["x-prime-operator-token"] === expected;
}

export interface WriteAuthOptions {
  mode?: AuthMode;
  verify?: typeof verifyPrivyAuthHeader;
  lookupWallets?: typeof fetchPrivySolanaWallets;
}

/**
 * Express middleware guarding every mutating `/api/*` request.
 */
export function requireWriteAuth(opts: WriteAuthOptions = {}) {
  const verify = opts.verify ?? verifyPrivyAuthHeader;
  const lookupWallets = opts.lookupWallets ?? fetchPrivySolanaWallets;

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

    if (mode === "demo") return next();

    if (!session.authenticated || !session.userId) {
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
      return res.status(400).json({
        error: "owner (your Solana wallet address) is required when auth is enforced",
      });
    }
    {
      try {
        const wallets = await lookupWallets(session.userId);
        if (wallets && !wallets.includes(owner)) {
          return res.status(403).json({
            error: "owner is not a Solana wallet linked to this Privy account",
          });
        }
      } catch (err) {
        return res.status(503).json({
          error: "Could not verify wallet ownership with Privy",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return next();
  };
}
