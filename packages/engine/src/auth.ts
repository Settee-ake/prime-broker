import {
  PrivyClient,
  verifyAccessToken,
  verifyIdentityToken,
  type User as PrivyUser,
} from "@privy-io/node";
import { createRemoteJWKSet, importSPKI, type CryptoKey, type JWTVerifyGetKey } from "jose";

/**
 * Server-side Privy integration, following https://docs.privy.io:
 *   - access tokens (`Authorization: Bearer <jwt>`) are verified with the official
 *     `@privy-io/node` `verifyAccessToken` (ES256, issuer `privy.io`, audience = app ID)
 *     against the app's JWKS, or against PRIVY_VERIFICATION_KEY when it is set
 *     (Dashboard > Configuration > App settings), which avoids a network fetch.
 *   - the user's linked Solana wallets come from the identity token
 *     (`privy-id-token` header, verified the same way) or, as a fallback, from the
 *     Privy REST API (`users()._get`), which needs PRIVY_APP_SECRET.
 */

export interface PrivyConfig {
  appId?: string;
  appSecret?: string;
  verificationKey?: string;
  apiUrl: string;
}

export function readPrivyConfig(env: NodeJS.ProcessEnv = process.env): PrivyConfig {
  const appId = (env.PRIVY_APP_ID || env.VITE_PRIVY_APP_ID || "").trim() || undefined;
  const appSecret = (env.PRIVY_APP_SECRET || "").trim() || undefined;
  // Render/Fly env vars often hold the PEM with literal "\n" sequences.
  const verificationKey =
    (env.PRIVY_VERIFICATION_KEY || "").trim().replace(/\\n/g, "\n") || undefined;
  return { appId, appSecret, verificationKey, apiUrl: env.PRIVY_API_URL || "https://api.privy.io" };
}

export interface VerifiedPrivySession {
  authenticated: boolean;
  /** True when a Privy App ID is configured on the server. */
  privyConfigured: boolean;
  /** True when the server can look up linked wallets without an identity token. */
  serverLookupConfigured?: boolean;
  userId?: string;
  sessionId?: string;
  appId?: string;
  mode: "privy_jwt_verified" | "guest_wallet";
  error?: string;
}

export type SolanaWalletKind = "embedded" | "external";

export interface PrivySolanaWallet {
  address: string;
  kind: SolanaWalletKind;
  /** e.g. "privy", "phantom", "solflare", "backpack". */
  walletClient?: string;
}

export interface PrivyIdentity {
  userId: string;
  email?: string;
  wallets: PrivySolanaWallet[];
  /** Where the wallet list came from. */
  source: "identity_token" | "privy_api";
}

// ---------------------------------------------------------------------------
// Verification keys and client (lazily created, cached per app ID)
// ---------------------------------------------------------------------------

let keyCache: { appId: string; key: CryptoKey | JWTVerifyGetKey } | null = null;

async function verificationKeyFor(cfg: PrivyConfig): Promise<CryptoKey | JWTVerifyGetKey> {
  const appId = cfg.appId!;
  if (keyCache && keyCache.appId === appId) return keyCache.key;
  const key = cfg.verificationKey
    ? await importSPKI(cfg.verificationKey, "ES256")
    : createRemoteJWKSet(new URL(`${cfg.apiUrl}/v1/apps/${appId}/jwks.json`), {
        cacheMaxAge: 60 * 60_000,
        cooldownDuration: 30_000,
        timeoutDuration: 5_000,
      });
  keyCache = { appId, key };
  return key;
}

let clientCache: { appId: string; client: PrivyClient } | null = null;

export function getPrivyClient(cfg: PrivyConfig = readPrivyConfig()): PrivyClient | null {
  if (!cfg.appId || !cfg.appSecret) return null;
  if (clientCache && clientCache.appId === cfg.appId) return clientCache.client;
  const client = new PrivyClient({
    appId: cfg.appId,
    appSecret: cfg.appSecret,
    jwtVerificationKey: cfg.verificationKey,
  });
  clientCache = { appId: cfg.appId, client };
  return client;
}

/** Test hook: forget cached keys/clients after env changes. */
export function resetPrivyCaches() {
  keyCache = null;
  clientCache = null;
  userCache.clear();
}

// ---------------------------------------------------------------------------
// Access token
// ---------------------------------------------------------------------------

function bearer(authHeader?: string): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return m ? m[1].trim() : null;
}

/**
 * Verifies a Privy access token from an `Authorization: Bearer <jwt>` header.
 * Never throws: an invalid or missing token yields `authenticated: false`.
 */
export async function verifyPrivyAuthHeader(
  authHeader?: string,
  cfg: PrivyConfig = readPrivyConfig()
): Promise<VerifiedPrivySession> {
  const base = {
    privyConfigured: Boolean(cfg.appId),
    serverLookupConfigured: Boolean(cfg.appId && cfg.appSecret),
    appId: cfg.appId,
  };
  const token = bearer(authHeader);
  if (!token) return { ...base, authenticated: false, mode: "guest_wallet" };
  if (!cfg.appId) {
    return { ...base, authenticated: false, mode: "guest_wallet", error: "PRIVY_APP_ID is not set on the server" };
  }
  try {
    const claims = await verifyAccessToken({
      access_token: token,
      app_id: cfg.appId,
      verification_key: await verificationKeyFor(cfg),
    });
    return {
      ...base,
      authenticated: true,
      userId: claims.user_id,
      sessionId: claims.session_id,
      mode: "privy_jwt_verified",
    };
  } catch (err) {
    return {
      ...base,
      authenticated: false,
      mode: "guest_wallet",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------
// Linked wallets
// ---------------------------------------------------------------------------

export function solanaWalletsOf(user: Pick<PrivyUser, "linked_accounts">): PrivySolanaWallet[] {
  const out: PrivySolanaWallet[] = [];
  for (const acct of user.linked_accounts ?? []) {
    const a = acct as { type?: string; chain_type?: string; address?: string; connector_type?: string; wallet_client_type?: string; wallet_client?: string };
    if (a.type !== "wallet" || a.chain_type !== "solana" || !a.address) continue;
    if (out.some((w) => w.address === a.address)) continue;
    const embedded = a.connector_type === "embedded" || a.wallet_client_type === "privy" || a.wallet_client === "privy";
    out.push({
      address: a.address,
      kind: embedded ? "embedded" : "external",
      walletClient: a.wallet_client_type ?? a.wallet_client,
    });
  }
  // Embedded wallet first: it is the default trading account.
  return out.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === "embedded" ? -1 : 1));
}

function emailOf(user: Pick<PrivyUser, "linked_accounts">): string | undefined {
  for (const acct of user.linked_accounts ?? []) {
    const a = acct as { type?: string; address?: string; email?: string };
    if (a.type === "email" && a.address) return a.address;
    if (a.type === "google_oauth" && a.email) return a.email;
  }
  return undefined;
}

const userCache = new Map<string, { identity: PrivyIdentity; fetchedAt: number }>();
const USER_TTL_MS = 60_000;

export interface ResolveIdentityOptions {
  /** Raw `privy-id-token` header value, if the client sent one. */
  identityToken?: string;
  /** Skip the REST cache (e.g. after a wallet-mismatch, the user may have just linked one). */
  fresh?: boolean;
  cfg?: PrivyConfig;
}

/**
 * Returns the caller's Privy identity (Solana wallets + email) or `null` when the
 * server has no way to resolve it (no identity token and no PRIVY_APP_SECRET).
 * Throws if Privy rejects the lookup.
 */
export async function resolvePrivyIdentity(
  userId: string,
  opts: ResolveIdentityOptions = {}
): Promise<PrivyIdentity | null> {
  const cfg = opts.cfg ?? readPrivyConfig();
  if (!cfg.appId) return null;

  if (opts.identityToken) {
    try {
      const user = await verifyIdentityToken({
        identity_token: opts.identityToken,
        app_id: cfg.appId,
        verification_key: await verificationKeyFor(cfg),
      });
      if (user.id === userId) {
        return { userId, email: emailOf(user), wallets: solanaWalletsOf(user), source: "identity_token" };
      }
    } catch {
      // stale or invalid identity token: fall back to the REST API below
    }
  }

  const client = getPrivyClient(cfg);
  if (!client) return null;
  const cached = userCache.get(userId);
  if (!opts.fresh && cached && Date.now() - cached.fetchedAt < USER_TTL_MS) return cached.identity;
  const user = await client.users()._get(userId);
  const identity: PrivyIdentity = {
    userId,
    email: emailOf(user),
    wallets: solanaWalletsOf(user),
    source: "privy_api",
  };
  userCache.set(userId, { identity, fetchedAt: Date.now() });
  return identity;
}

/** Back-compat helper: addresses of the user's Privy-linked Solana wallets. */
export async function fetchPrivySolanaWallets(
  userId: string,
  opts: ResolveIdentityOptions = {}
): Promise<string[] | null> {
  const identity = await resolvePrivyIdentity(userId, opts);
  return identity ? identity.wallets.map((w) => w.address) : null;
}
