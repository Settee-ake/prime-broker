import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  decodeVaultConfig,
  encodeConfigProposal,
  encodeInitVaultParams,
  programDataAddress,
} from "./vaultConfig.js";

const k = () => Keypair.generate().publicKey;

/** Builds the Borsh bytes Rust would write for PrimeVaultConfig (state.rs). */
function rustConfigBytes(
  p: { admin: PublicKey; keeper: PublicKey; guardian: PublicKey; paused: boolean },
  pendingProposal?: Buffer,
  eta?: bigint
): Buffer {
  const parts: Buffer[] = [];
  const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
  const i64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigInt64LE(v); return b; };
  parts.push(Buffer.from([1]), p.admin.toBuffer(), p.keeper.toBuffer(), Buffer.from([254]));
  parts.push(u16(1000), u16(500), u16(150), u16(250), u64(7_000_000n), u64(1_500_000n));
  parts.push(p.guardian.toBuffer(), Buffer.from([p.paused ? 1 : 0]), u32(86_400), u64(50_000_000_000n));
  if (pendingProposal) parts.push(Buffer.from([1]), pendingProposal, i64(eta ?? 0n));
  else parts.push(Buffer.from([0]));
  return Buffer.concat([...parts, Buffer.alloc(64)]);
}

test("decodes vault config with and without a pending change", () => {
  const admin = k(), keeper = k(), guardian = k();
  const plain = decodeVaultConfig(rustConfigBytes({ admin, keeper, guardian, paused: true }));
  assert.equal(plain.admin, admin.toBase58());
  assert.equal(plain.guardian, guardian.toBase58());
  assert.equal(plain.paused, true);
  assert.equal(plain.timelockSecs, 86_400);
  assert.equal(plain.maxAttestedPnlUsdc, 50_000);
  assert.equal(plain.totalDepositsUsdc, 7);
  assert.equal(plain.pending, null);

  const newAdmin = k();
  const proposal = encodeConfigProposal({
    admin: newAdmin, keeper, guardian,
    initialMarginBps: 2000, maintenanceMarginBps: 1000, hedgeBasisBufferBps: 200,
    liquidationPenaltyBps: 300, timelockSecs: 172_800, maxAttestedPnlUsdc: 1_000,
  });
  const withPending = decodeVaultConfig(rustConfigBytes({ admin, keeper, guardian, paused: false }, proposal, 1_900_000_000n));
  assert.equal(withPending.pending?.admin, newAdmin.toBase58());
  assert.equal(withPending.pending?.initialMarginBps, 2000);
  assert.equal(withPending.pending?.timelockSecs, 172_800);
  assert.equal(withPending.pending?.maxAttestedPnlUsdc, 1_000);
  assert.equal(withPending.pending?.eta, 1_900_000_000);
});

test("init params and proposals have the Rust Borsh sizes", () => {
  const init = encodeInitVaultParams({
    keeper: k(), admin: k(), guardian: k(),
    initialMarginBps: 1000, maintenanceMarginBps: 500, hedgeBasisBufferBps: 150,
    timelockSecs: 86_400, maxAttestedPnlUsdc: 50_000,
  });
  assert.equal(init.length, 32 + 6 + 32 + 32 + 4 + 8);
  assert.equal(init.readBigUInt64LE(init.length - 8), 50_000_000_000n);
});

test("program data address is the loader PDA of the program id", () => {
  const programId = new PublicKey("4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h");
  const a = programDataAddress(programId);
  assert.ok(PublicKey.isOnCurve(a.toBytes()) === false);
});
