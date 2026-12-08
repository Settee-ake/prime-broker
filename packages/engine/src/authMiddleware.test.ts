import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrivyIdentity, VerifiedPrivySession } from "./auth.js";
import { requireWriteAuth, resolveAuthMode } from "./authMiddleware.js";

const WALLET = "Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG";
const OTHER = "7irhaAGVm21JryxAgfdPfqkWisg8QJJrsh4qZSU2JpXY";

const authed = async (): Promise<VerifiedPrivySession> => ({
  authenticated: true,
  privyConfigured: true,
  userId: "did:privy:abc",
  mode: "privy_jwt_verified",
});
const owns =
  (...addresses: string[]) =>
  async (): Promise<PrivyIdentity> => ({
    userId: "did:privy:abc",
    source: "identity_token",
    wallets: addresses.map((address, i) => ({ address, kind: i === 0 ? "embedded" : "external" })),
  });
const guest = async (): Promise<VerifiedPrivySession> => ({
  authenticated: false,
  privyConfigured: true,
  mode: "guest_wallet",
});

async function run(
  mw: ReturnType<typeof requireWriteAuth>,
  req: { method: string; path: string; body?: unknown; headers?: Record<string, string> }
) {
  let status = 200;
  let nextCalled = false;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  };
  await mw(
    { headers: {}, body: {}, ...req } as never,
    res as never,
    () => {
      nextCalled = true;
    }
  );
  return { status, nextCalled };
}

test("resolveAuthMode defaults to enforce only when Privy is configured", () => {
  assert.equal(resolveAuthMode({}), "demo");
  assert.equal(resolveAuthMode({ VITE_PRIVY_APP_ID: "app" }), "enforce");
  assert.equal(resolveAuthMode({ VITE_PRIVY_APP_ID: "app", PRIME_AUTH_MODE: "demo" }), "demo");
});

test("enforce mode rejects unauthenticated writes but allows reads and simulations", async () => {
  const mw = requireWriteAuth({ mode: "enforce", verify: guest, resolveIdentity: owns(WALLET) });
  assert.equal((await run(mw, { method: "POST", path: "/api/execute", body: { owner: WALLET } })).status, 401);
  assert.ok((await run(mw, { method: "GET", path: "/api/account" })).nextCalled);
  assert.ok((await run(mw, { method: "POST", path: "/api/stress-test" })).nextCalled);
});

test("enforce mode binds owner to the caller's Privy-linked wallets", async () => {
  const mw = requireWriteAuth({ mode: "enforce", verify: authed, resolveIdentity: owns(WALLET) });
  assert.ok((await run(mw, { method: "POST", path: "/api/deposit", body: { owner: WALLET } })).nextCalled);
  assert.equal((await run(mw, { method: "POST", path: "/api/deposit", body: { owner: OTHER } })).status, 403);
  assert.equal((await run(mw, { method: "POST", path: "/api/deposit", body: {} })).status, 400);
});

test("operator routes accept a signed-in user or the operator token", async () => {
  process.env.PRIME_OPERATOR_TOKEN = "s3cret";
  const guestMw = requireWriteAuth({ mode: "enforce", verify: guest });
  const withToken = await run(guestMw, {
    method: "POST",
    path: "/api/prime/rebalance-treasury",
    headers: { "x-prime-operator-token": "s3cret" },
  });
  assert.ok(withToken.nextCalled);
  assert.equal((await run(guestMw, { method: "POST", path: "/api/prime/liquidate" })).status, 401);
  const authedMw = requireWriteAuth({ mode: "enforce", verify: authed });
  assert.ok((await run(authedMw, { method: "POST", path: "/api/prime/liquidate" })).nextCalled);
  delete process.env.PRIME_OPERATOR_TOKEN;
});

test("demo mode lets guest writes through", async () => {
  const mw = requireWriteAuth({ mode: "demo", verify: guest });
  assert.ok((await run(mw, { method: "POST", path: "/api/execute", body: {} })).nextCalled);
});

test("binding records the Privy user -> wallet mapping and accepts external wallets", async () => {
  const bound: Array<[string, string, string]> = [];
  const mw = requireWriteAuth({
    mode: "enforce",
    verify: authed,
    resolveIdentity: owns(WALLET, OTHER),
    onBound: (uid, w) => bound.push([uid, w.address, w.kind]),
  });
  assert.ok((await run(mw, { method: "POST", path: "/api/execute", body: { owner: OTHER } })).nextCalled);
  assert.deepEqual(bound, [["did:privy:abc", OTHER, "external"]]);
});

test("enforce mode fails closed when wallets cannot be resolved", async () => {
  const mw = requireWriteAuth({ mode: "enforce", verify: authed, resolveIdentity: async () => null });
  assert.equal((await run(mw, { method: "POST", path: "/api/execute", body: { owner: WALLET } })).status, 503);
});

test("a newly linked wallet is found by an uncached retry", async () => {
  let calls = 0;
  const mw = requireWriteAuth({
    mode: "enforce",
    verify: authed,
    resolveIdentity: async (_uid, opts) => {
      calls += 1;
      return opts?.fresh ? owns(WALLET, OTHER)() : owns(WALLET)();
    },
  });
  assert.ok((await run(mw, { method: "POST", path: "/api/execute", body: { owner: OTHER } })).nextCalled);
  assert.equal(calls, 2);
});

test("demo mode still binds signed-in callers to their own wallets", async () => {
  const mw = requireWriteAuth({ mode: "demo", verify: authed, resolveIdentity: owns(WALLET) });
  assert.equal((await run(mw, { method: "POST", path: "/api/execute", body: { owner: OTHER } })).status, 403);
  assert.ok((await run(mw, { method: "POST", path: "/api/execute", body: { owner: WALLET } })).nextCalled);
});

test("the Solana RPC relay is not treated as a ledger write", async () => {
  const mw = requireWriteAuth({ mode: "enforce", verify: guest });
  assert.ok((await run(mw, { method: "POST", path: "/api/solana-rpc" })).nextCalled);
});
