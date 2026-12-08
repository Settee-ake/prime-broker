import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from "node:crypto";

export interface VerifiedPrivySession {
  authenticated: boolean;
  privyConfigured: boolean;
  userId?: string;
  appId?: string;
  mode: "privy_jwt_verified" | "guest_wallet";
  error?: string;
}

interface JwksCache {
  keys: Array<JsonWebKey & { kid?: string }>;
  fetchedAt: number;
}

let jwksCache: JwksCache | null = null;
const JWKS_TTL_MS = 10 * 60_000;

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, "base64");
}

async function fetchPrivyJwks(appId: string): Promise<Array<JsonWebKey & { kid?: string }>> {
  if (jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const resp = await fetch(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!resp.ok) throw new Error(`Privy JWKS HTTP ${resp.status}`);
  const data = (await resp.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = data.keys ?? [];
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

/**
 * Verifies a Privy Access Token JWT (`Authorization: Bearer <token>`) against
 * Privy's official app JWKS (`ES256` / `RS256`) using Node's native `node:crypto`.
 */
export async function verifyPrivyAuthHeader(
  authHeader?: string
): Promise<VerifiedPrivySession> {
  const appId = process.env.PRIVY_APP_ID || process.env.VITE_PRIVY_APP_ID;
  const privyConfigured = Boolean(appId && process.env.PRIVY_APP_SECRET);

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return {
      authenticated: false,
      privyConfigured,
      appId: appId || undefined,
      mode: "guest_wallet",
    };
  }

  const token = authHeader.slice(7).trim();
  if (!appId || !token) {
    return {
      authenticated: false,
      privyConfigured,
      mode: "guest_wallet",
      error: "Missing PRIVY_APP_ID or token",
    };
  }

  try {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("Malformed JWT");
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as {
      sub?: string;
      aud?: string;
      iss?: string;
      exp?: number;
    };

    if (header.alg !== "ES256" && header.alg !== "RS256") {
      throw new Error(`Unsupported JWT alg ${header.alg}`);
    }
    if (payload.iss && payload.iss !== "privy.io") {
      throw new Error("JWT issuer mismatch");
    }
    if (payload.aud !== appId) {
      throw new Error("JWT audience mismatch");
    }
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      throw new Error("JWT expired");
    }

    const keys = await fetchPrivyJwks(appId);
    const jwk = keys.find((k) => !header.kid || k.kid === header.kid) ?? keys[0];
    if (!jwk) throw new Error("No matching Privy JWK");

    const publicKey = createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`);
    const sigBytes = base64UrlDecode(sigB64);

    const verified =
      header.alg === "ES256"
        ? cryptoVerify("sha256", signingInput, { key: publicKey, dsaEncoding: "ieee-p1363" }, sigBytes)
        : cryptoVerify("sha256", signingInput, publicKey, sigBytes);

    if (!verified) throw new Error("Invalid JWT signature");

    return {
      authenticated: true,
      privyConfigured,
      userId: payload.sub,
      appId,
      mode: "privy_jwt_verified",
    };
  } catch (err) {
    return {
      authenticated: false,
      privyConfigured,
      appId,
      mode: "guest_wallet",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
