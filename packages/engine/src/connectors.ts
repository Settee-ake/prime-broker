import nacl from "tweetnacl";
import bs58 from "bs58";

/**
 * Recursively sorts object keys per Pacifica's canonical Ed25519 signing spec.
 * See: https://docs.pacifica.fi/api-documentation/api/signing/api-agent-keys
 */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.keys(obj)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortKeysDeep(obj[key]);
        return acc;
      }, {});
  }
  return value;
}

export interface PacificaSignedPayload {
  account: string;
  agent_wallet: string | null;
  signature: string;
  timestamp: number;
  expiry_window: number;
  [key: string]: unknown;
}

/**
 * Loads an Ed25519 secret key from base58, accepting both the 64-byte Solana
 * secret-key encoding and the raw 32-byte seed format Pacifica's UI exports.
 */
export function decodeEd25519SecretKey(secretKeyBase58: string): Uint8Array {
  const decoded = bs58.decode(secretKeyBase58);
  if (decoded.length === 64) return decoded;
  if (decoded.length === 32) return nacl.sign.keyPair.fromSeed(decoded).secretKey;
  throw new Error(`invalid Ed25519 secret key length: ${decoded.length} bytes`);
}

/**
 * Signs a Pacifica REST write payload using an Ed25519 Agent Wallet secret key.
 */
export function signPacificaRequest(params: {
  account: string;
  agentWallet?: string;
  secretKeyBase58: string;
  type: string;
  data: Record<string, unknown>;
  expiryWindowMs?: number;
}): PacificaSignedPayload {
  const timestamp = Date.now();
  const expiry_window = params.expiryWindowMs ?? 5000;
  const toSign = sortKeysDeep({
    timestamp,
    expiry_window,
    type: params.type,
    data: params.data,
  });

  const messageBytes = new TextEncoder().encode(JSON.stringify(toSign));
  const secretKey = decodeEd25519SecretKey(params.secretKeyBase58);
  const sig = nacl.sign.detached(messageBytes, secretKey);

  return {
    account: params.account,
    agent_wallet: params.agentWallet ?? null,
    signature: bs58.encode(sig),
    timestamp,
    expiry_window,
    ...params.data,
  };
}

/**
 * Builds Phoenix Perps no-referral PDA onboarding payload.
 * Confirmed by Phoenix docs: `traderAuthority` may be an off-curve Solana PDA.
 */
export function buildPhoenixPdaRegisterRequest(
  traderAuthorityPda: string,
  feePayerPubkey: string
) {
  return {
    endpoint: "https://perp-api.phoenix.trade/v1/exchange/build-register-ixs",
    method: "POST" as const,
    body: {
      traderAuthority: traderAuthorityPda,
      feePayer: feePayerPubkey,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
      maxPositions: 128,
    },
  };
}
