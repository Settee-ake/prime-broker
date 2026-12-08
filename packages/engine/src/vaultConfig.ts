/**
 * Borsh codecs for the prime-vault governance surface. Layouts mirror
 * `programs/prime-vault/src/state.rs` and `instructions/init_vault.rs` exactly.
 */
import { PublicKey } from "@solana/web3.js";

export const BPF_LOADER_UPGRADEABLE_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

export interface ConfigProposal {
  admin: PublicKey;
  keeper: PublicKey;
  guardian: PublicKey;
  initialMarginBps: number;
  maintenanceMarginBps: number;
  hedgeBasisBufferBps: number;
  liquidationPenaltyBps: number;
  timelockSecs: number;
  maxAttestedPnlUsdc: number;
}

export interface InitVaultParams {
  keeper: PublicKey;
  initialMarginBps: number;
  maintenanceMarginBps: number;
  hedgeBasisBufferBps: number;
  admin: PublicKey;
  guardian: PublicKey;
  timelockSecs: number;
  maxAttestedPnlUsdc: number;
}

export interface VaultConfig {
  initialized: boolean;
  admin: string;
  keeper: string;
  guardian: string;
  initialMarginBps: number;
  maintenanceMarginBps: number;
  hedgeBasisBufferBps: number;
  liquidationPenaltyBps: number;
  totalDepositsUsdc: number;
  insuranceFundUsdc: number;
  paused: boolean;
  timelockSecs: number;
  maxAttestedPnlUsdc: number;
  pending: (Omit<ConfigProposal, "admin" | "keeper" | "guardian"> & {
    admin: string;
    keeper: string;
    guardian: string;
    eta: number;
  }) | null;
}

const usdcE6 = (usd: number) => BigInt(Math.round(usd * 1_000_000));

export function programDataAddress(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([programId.toBuffer()], BPF_LOADER_UPGRADEABLE_ID)[0];
}

export function encodeInitVaultParams(p: InitVaultParams): Buffer {
  const b = Buffer.alloc(32 + 2 * 3 + 32 + 32 + 4 + 8);
  let o = 0;
  p.keeper.toBuffer().copy(b, o); o += 32;
  b.writeUInt16LE(p.initialMarginBps, o); o += 2;
  b.writeUInt16LE(p.maintenanceMarginBps, o); o += 2;
  b.writeUInt16LE(p.hedgeBasisBufferBps, o); o += 2;
  p.admin.toBuffer().copy(b, o); o += 32;
  p.guardian.toBuffer().copy(b, o); o += 32;
  b.writeUInt32LE(p.timelockSecs, o); o += 4;
  b.writeBigUInt64LE(usdcE6(p.maxAttestedPnlUsdc), o);
  return b;
}

export function encodeConfigProposal(p: ConfigProposal): Buffer {
  const b = Buffer.alloc(32 * 3 + 2 * 4 + 4 + 8);
  let o = 0;
  for (const k of [p.admin, p.keeper, p.guardian]) {
    k.toBuffer().copy(b, o);
    o += 32;
  }
  for (const v of [p.initialMarginBps, p.maintenanceMarginBps, p.hedgeBasisBufferBps, p.liquidationPenaltyBps]) {
    b.writeUInt16LE(v, o);
    o += 2;
  }
  b.writeUInt32LE(p.timelockSecs, o); o += 4;
  b.writeBigUInt64LE(usdcE6(p.maxAttestedPnlUsdc), o);
  return b;
}

export function decodeVaultConfig(data: Buffer): VaultConfig {
  let o = 0;
  const u8 = () => data.readUInt8(o++);
  const u16 = () => { const v = data.readUInt16LE(o); o += 2; return v; };
  const u32 = () => { const v = data.readUInt32LE(o); o += 4; return v; };
  const u64 = () => { const v = data.readBigUInt64LE(o); o += 8; return v; };
  const i64 = () => { const v = data.readBigInt64LE(o); o += 8; return v; };
  const key = () => { const k = new PublicKey(data.subarray(o, o + 32)).toBase58(); o += 32; return k; };
  const usd = (v: bigint) => Number(v) / 1_000_000;

  const initialized = u8() === 1;
  const admin = key();
  const keeper = key();
  u8(); // phoenix_authority_bump
  const initialMarginBps = u16();
  const maintenanceMarginBps = u16();
  const hedgeBasisBufferBps = u16();
  const liquidationPenaltyBps = u16();
  const totalDepositsUsdc = usd(u64());
  const insuranceFundUsdc = usd(u64());
  const guardian = key();
  const paused = u8() === 1;
  const timelockSecs = u32();
  const maxAttestedPnlUsdc = usd(u64());
  let pending: VaultConfig["pending"] = null;
  if (u8() === 1) {
    const pAdmin = key();
    const pKeeper = key();
    const pGuardian = key();
    pending = {
      admin: pAdmin,
      keeper: pKeeper,
      guardian: pGuardian,
      initialMarginBps: u16(),
      maintenanceMarginBps: u16(),
      hedgeBasisBufferBps: u16(),
      liquidationPenaltyBps: u16(),
      timelockSecs: u32(),
      maxAttestedPnlUsdc: usd(u64()),
      eta: Number(i64()),
    };
  }
  return {
    initialized,
    admin,
    keeper,
    guardian,
    initialMarginBps,
    maintenanceMarginBps,
    hedgeBasisBufferBps,
    liquidationPenaltyBps,
    totalDepositsUsdc,
    insuranceFundUsdc,
    paused,
    timelockSecs,
    maxAttestedPnlUsdc,
    pending,
  };
}

/** On-chain venue codes (`VenueCode` in state.rs). Venues without a code can't be attested yet. */
export const ONCHAIN_VENUE_CODE: Partial<Record<string, number>> = {
  phoenix: 0,
  pacifica: 1,
  backpack: 2,
  imperial: 3,
};
