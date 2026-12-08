import assert from "node:assert/strict";
import { test } from "node:test";
import { SolvencyAttestor, verifyInclusionProof } from "./solvency.js";

const users = Array.from({ length: 7 }, (_, i) => ({
  owner: `user${i}`,
  equityUsd: 1000 * (i + 1) + 0.123456,
}));

test("every user's inclusion proof verifies against the epoch root", () => {
  const att = new SolvencyAttestor();
  const epoch = att.computeEpoch(users, [{ label: "Vault USDC", usd: 40_000, source: "onchain" }]);
  assert.equal(epoch.userCount, 7);
  for (const u of users) {
    const proof = att.proof(u.owner)!;
    assert.ok(proof, u.owner);
    assert.ok(verifyInclusionProof(proof), `proof for ${u.owner}`);
  }
});

test("tampered equity or wrong root fails verification", () => {
  const att = new SolvencyAttestor();
  att.computeEpoch(users, []);
  const proof = att.proof("user3")!;
  assert.equal(verifyInclusionProof({ ...proof, equityE6: "1" }), false);
  assert.equal(verifyInclusionProof({ ...proof, merkleRoot: "00".repeat(32) }), false);
});

test("solvency check compares assets to summed liabilities", () => {
  const att = new SolvencyAttestor();
  const liabilities = users.reduce((s, u) => s + u.equityUsd, 0);
  const ok = att.computeEpoch(users, [{ label: "Vault", usd: liabilities + 1, source: "onchain" }]);
  assert.equal(ok.solvent, true);
  const bad = att.computeEpoch(users, [{ label: "Vault", usd: liabilities - 100, source: "onchain" }]);
  assert.equal(bad.solvent, false);
  assert.equal(bad.epoch, 2);
  assert.equal(att.list().length, 2);
});

test("root is independent of input order", () => {
  const a = new SolvencyAttestor().computeEpoch(users, []);
  const b = new SolvencyAttestor().computeEpoch([...users].reverse(), []);
  assert.equal(a.merkleRoot, b.merkleRoot);
});
