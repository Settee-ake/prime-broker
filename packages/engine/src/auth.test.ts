import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { SignJWT, importPKCS8 } from "jose";
import { readPrivyConfig, resetPrivyCaches, resolvePrivyIdentity, solanaWalletsOf, verifyPrivyAuthHeader } from "./auth.js";

const APP_ID = "cm-test-app";
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const spki = publicKey.export({ type: "spki", format: "pem" }).toString();
const pkcs8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const cfg = { ...readPrivyConfig({}), appId: APP_ID, verificationKey: spki };

async function sign(claims: Record<string, unknown>, opts: { aud?: string; exp?: string; sub?: string } = {}) {
  const key = await importPKCS8(pkcs8, "ES256");
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setIssuer("privy.io")
    .setAudience(opts.aud ?? APP_ID)
    .setSubject(opts.sub ?? "did:privy:user1")
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(key);
}

test("verifies a Privy ES256 access token with the official SDK", async () => {
  resetPrivyCaches();
  const token = await sign({ sid: "sess1" });
  const s = await verifyPrivyAuthHeader(`Bearer ${token}`, cfg);
  assert.equal(s.authenticated, true);
  assert.equal(s.userId, "did:privy:user1");
  assert.equal(s.sessionId, "sess1");
});

test("rejects tokens for another app, expired tokens and missing headers", async () => {
  resetPrivyCaches();
  const wrongAud = await sign({ sid: "s" }, { aud: "other-app" });
  assert.equal((await verifyPrivyAuthHeader(`Bearer ${wrongAud}`, cfg)).authenticated, false);
  const expired = await sign({ sid: "s" }, { exp: "-1m" });
  assert.equal((await verifyPrivyAuthHeader(`Bearer ${expired}`, cfg)).authenticated, false);
  const none = await verifyPrivyAuthHeader(undefined, cfg);
  assert.equal(none.authenticated, false);
  assert.equal(none.privyConfigured, true);
});

test("reads embedded and external Solana wallets from an identity token", async () => {
  resetPrivyCaches();
  const linked = [
    { type: "email", address: "a@b.co", verified_at: 1, first_verified_at: 1, latest_verified_at: 1 },
    { type: "wallet", chain_type: "solana", address: "Ext1111111111111111111111111111111111111111", wallet_client_type: "phantom", connector_type: "solana_adapter", verified_at: 1, first_verified_at: 1, latest_verified_at: 1, wallet_client: "unknown" },
    { type: "wallet", chain_type: "solana", address: "Emb1111111111111111111111111111111111111111", wallet_client_type: "privy", connector_type: "embedded", wallet_client: "privy", verified_at: 1, first_verified_at: 1, latest_verified_at: 1, imported: false, delegated: false, wallet_index: 0, id: null, chain_id: "solana:mainnet", public_key: "x", recovery_method: "privy", user_can_sign: true },
    { type: "wallet", chain_type: "ethereum", address: "0xabc", verified_at: 1, first_verified_at: 1, latest_verified_at: 1, wallet_client: "unknown" },
  ];
  const idToken = await sign({ linked_accounts: JSON.stringify(linked), cr: String(Math.floor(Date.now() / 1000)) });
  const identity = await resolvePrivyIdentity("did:privy:user1", { identityToken: idToken, cfg });
  assert.ok(identity);
  assert.equal(identity.source, "identity_token");
  assert.equal(identity.email, "a@b.co");
  assert.deepEqual(
    identity.wallets.map((w) => [w.address.slice(0, 3), w.kind]),
    [["Emb", "embedded"], ["Ext", "external"]]
  );
  // Identity token of another user is ignored; with no app secret there is no fallback.
  assert.equal(await resolvePrivyIdentity("did:privy:someone-else", { identityToken: idToken, cfg }), null);
});

test("solanaWalletsOf ignores non-Solana accounts and de-duplicates", () => {
  const w = solanaWalletsOf({
    linked_accounts: [
      { type: "wallet", chain_type: "solana", address: "A", connector_type: "embedded" },
      { type: "wallet", chain_type: "solana", address: "A", connector_type: "embedded" },
      { type: "wallet", chain_type: "ethereum", address: "0x1" },
    ] as never,
  });
  assert.equal(w.length, 1);
});
