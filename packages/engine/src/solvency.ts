import { createHash } from "node:crypto";

/**
 * Proof-of-Solvency: every epoch the engine commits to all user net equities in a
 * Merkle tree and publishes
 *
 *     Assets (vault USDC + omnibus venue balances + insurance fund) >= Sum(user net equities)
 *
 * Any user can fetch their inclusion proof and recompute the root locally
 * (see `verifyInclusionProof`), so the engine can't silently drop or shrink a balance.
 *
 * Hashing (sha256, hex):
 *   leaf = H(0x00 || "<epoch>:<owner>:<equityE6>")
 *   node = H(0x01 || min(a, b) || max(a, b))    // sorted pairs: proofs need no left/right flags
 * An odd node at the end of a level is promoted unchanged.
 */

export interface SolvencyLeafInput {
  owner: string;
  equityUsd: number;
}

export interface AssetLine {
  label: string;
  usd: number;
  /** "onchain" = read from Solana; "engine" = engine-reported (not independently verifiable yet). */
  source: "onchain" | "engine";
}

export interface SolvencyEpoch {
  epoch: number;
  timestamp: number;
  merkleRoot: string;
  userCount: number;
  totalLiabilitiesUsd: number;
  totalAssetsUsd: number;
  assets: AssetLine[];
  /** assets / liabilities, as a percentage (Infinity shown as null when no liabilities). */
  coverageRatioPct: number | null;
  solvent: boolean;
  onchainAttestation?: { signature: string; explorerUrl: string } | null;
}

export interface InclusionProof {
  epoch: number;
  owner: string;
  equityE6: string;
  leaf: string;
  siblings: string[];
  merkleRoot: string;
}

function sha256Hex(...parts: Buffer[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex");
}

export function toE6(usd: number): bigint {
  return BigInt(Math.max(0, Math.round(usd * 1_000_000)));
}

export function hashLeaf(epoch: number, owner: string, equityE6: bigint | string): string {
  return sha256Hex(Buffer.from([0]), Buffer.from(`${epoch}:${owner}:${equityE6.toString()}`, "utf8"));
}

export function hashNode(a: string, b: string): string {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return sha256Hex(Buffer.from([1]), Buffer.from(lo, "hex"), Buffer.from(hi, "hex"));
}

/** Builds all tree levels (level 0 = leaves). */
export function buildMerkleLevels(leaves: string[]): string[][] {
  if (leaves.length === 0) return [[sha256Hex(Buffer.from("prime-solvency:empty"))]];
  const levels: string[][] = [leaves];
  while (levels[levels.length - 1].length > 1) {
    const prev = levels[levels.length - 1];
    const next: string[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      next.push(i + 1 < prev.length ? hashNode(prev[i], prev[i + 1]) : prev[i]);
    }
    levels.push(next);
  }
  return levels;
}

export function proofForIndex(levels: string[][], index: number): string[] {
  const siblings: string[] = [];
  let idx = index;
  for (let l = 0; l < levels.length - 1; l++) {
    const level = levels[l];
    const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
    if (sib < level.length) siblings.push(level[sib]);
    idx = Math.floor(idx / 2);
  }
  return siblings;
}

/** Recomputes the root from a leaf + siblings; returns true when it matches. */
export function verifyInclusionProof(proof: InclusionProof): boolean {
  let node = hashLeaf(proof.epoch, proof.owner, proof.equityE6);
  if (node !== proof.leaf) return false;
  for (const s of proof.siblings) node = hashNode(node, s);
  return node === proof.merkleRoot;
}

interface EpochTree {
  epoch: SolvencyEpoch;
  owners: string[];
  equitiesE6: bigint[];
  levels: string[][];
}

export class SolvencyAttestor {
  private history: EpochTree[] = [];
  private nextEpoch = 1;
  private readonly maxHistory: number;

  constructor(maxHistory = 48) {
    this.maxHistory = maxHistory;
  }

  computeEpoch(users: SolvencyLeafInput[], assets: AssetLine[], now = Date.now()): SolvencyEpoch {
    const epochNo = this.nextEpoch++;
    // Deterministic order so anyone with the full leaf set can rebuild the same root.
    const sorted = [...users]
      .map((u) => ({ owner: u.owner, e6: toE6(u.equityUsd) }))
      .sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0));
    const leaves = sorted.map((u) => hashLeaf(epochNo, u.owner, u.e6));
    const levels = buildMerkleLevels(leaves);
    const totalLiabilitiesE6 = sorted.reduce((s, u) => s + u.e6, 0n);
    const totalLiabilitiesUsd = Number(totalLiabilitiesE6) / 1_000_000;
    const totalAssetsUsd = Number(assets.reduce((s, a) => s + a.usd, 0).toFixed(2));

    const epoch: SolvencyEpoch = {
      epoch: epochNo,
      timestamp: now,
      merkleRoot: levels[levels.length - 1][0],
      userCount: sorted.length,
      totalLiabilitiesUsd: Number(totalLiabilitiesUsd.toFixed(2)),
      totalAssetsUsd,
      assets,
      coverageRatioPct:
        totalLiabilitiesUsd > 0
          ? Number(((totalAssetsUsd / totalLiabilitiesUsd) * 100).toFixed(2))
          : null,
      solvent: totalAssetsUsd + 1e-6 >= totalLiabilitiesUsd,
      onchainAttestation: null,
    };

    this.history.unshift({
      epoch,
      owners: sorted.map((u) => u.owner),
      equitiesE6: sorted.map((u) => u.e6),
      levels,
    });
    this.history = this.history.slice(0, this.maxHistory);
    return epoch;
  }

  latest(): SolvencyEpoch | null {
    return this.history[0]?.epoch ?? null;
  }

  list(): SolvencyEpoch[] {
    return this.history.map((h) => h.epoch);
  }

  attachOnchainAttestation(epochNo: number, att: { signature: string; explorerUrl: string }) {
    const h = this.history.find((e) => e.epoch.epoch === epochNo);
    if (h) h.epoch.onchainAttestation = att;
  }

  proof(owner: string, epochNo?: number): InclusionProof | null {
    const h = epochNo ? this.history.find((e) => e.epoch.epoch === epochNo) : this.history[0];
    if (!h) return null;
    const idx = h.owners.indexOf(owner);
    if (idx < 0) return null;
    return {
      epoch: h.epoch.epoch,
      owner,
      equityE6: h.equitiesE6[idx].toString(),
      leaf: h.levels[0][idx],
      siblings: proofForIndex(h.levels, idx),
      merkleRoot: h.epoch.merkleRoot,
    };
  }
}
