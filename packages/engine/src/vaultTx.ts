import { createHash } from "node:crypto";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { PRIME_VAULT_PROGRAM_ID, deriveMarginPda, deriveVaultPda } from "./solanaVault.js";

/** Mainnet USDC by default; set PRIME_USDC_MINT to Circle devnet USDC for a devnet rehearsal. */
const MAINNET_USDC_MINT = new PublicKey(
  process.env.PRIME_USDC_MINT ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
);
const SPL_TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

function computeDiscriminant(name: string): Buffer {
  return createHash("sha256").update(name).digest().subarray(0, 8);
}

function deriveAta(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), SPL_TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

function createAtaIdempotentIx(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });
}

export function vaultCollateralAccountMetas(p: {
  action: "deposit" | "withdraw";
  owner: PublicKey;
  vaultPda: PublicKey;
  marginPda: PublicKey;
  userUsdcAta: PublicKey;
  vaultUsdcAta: PublicKey;
}) {
  const head = [
    { pubkey: p.owner, isSigner: true, isWritable: true },
    { pubkey: p.vaultPda, isSigner: false, isWritable: true },
    { pubkey: p.marginPda, isSigner: false, isWritable: true },
  ];
  const custody = [
    { pubkey: p.userUsdcAta, isSigner: false, isWritable: true },
    { pubkey: p.vaultUsdcAta, isSigner: false, isWritable: true },
    { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
  ];
  return p.action === "deposit"
    ? [...head, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, ...custody]
    : [...head, ...custody];
}

export interface DecodedVaultInstruction {
  action: "deposit" | "withdraw";
  owner: string;
  amountUsd: number;
}

/**
 * Finds the prime-vault deposit/withdraw instruction in a signed transaction and decodes it.
 * Returns null when the transaction doesn't call prime-vault deposit/withdraw.
 */
export function decodeVaultCollateralTx(tx: Transaction): DecodedVaultInstruction | null {
  const depositDisc = computeDiscriminant("global:deposit");
  const withdrawDisc = computeDiscriminant("global:withdraw");
  for (const ix of tx.instructions) {
    if (!ix.programId.equals(PRIME_VAULT_PROGRAM_ID) || ix.data.length < 16) continue;
    const disc = ix.data.subarray(0, 8);
    const action = disc.equals(depositDisc) ? "deposit" : disc.equals(withdrawDisc) ? "withdraw" : null;
    if (!action) continue;
    const amountE6 = ix.data.readBigUInt64LE(8);
    return {
      action,
      owner: ix.keys[0].pubkey.toBase58(),
      amountUsd: Number(amountE6) / 1_000_000,
    };
  }
  return null;
}

export interface BuiltVaultTransaction {
  action: "deposit" | "withdraw";
  owner: string;
  amountUsd: number;
  programId: string;
  vaultPda: string;
  marginPda: string;
  userUsdcAta: string;
  vaultUsdcAta: string;
  usdcMint: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  serializedTxBase64: string;
}

/**
 * Builds a real unsigned Solana Transaction for `prime-vault::deposit` or `withdraw`
 * with Mainnet SPL USDC ATAs, ready for Privy / Phantom wallet signing in the browser.
 */
export async function buildVaultCollateralTx(params: {
  connection: Connection;
  ownerAddress: string;
  action: "deposit" | "withdraw";
  amountUsd: number;
}): Promise<BuiltVaultTransaction> {
  const owner = new PublicKey(params.ownerAddress);
  const [vaultPda] = deriveVaultPda();
  const [marginPda] = deriveMarginPda(owner);
  const userUsdcAta = deriveAta(owner, MAINNET_USDC_MINT);
  const vaultUsdcAta = deriveAta(vaultPda, MAINNET_USDC_MINT);

  const amountE6 = BigInt(Math.round(params.amountUsd * 1_000_000));
  const disc = computeDiscriminant(
    params.action === "deposit" ? "global:deposit" : "global:withdraw"
  );
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(amountE6, 8);

  // Account order must match `programs/prime-vault/src/instructions/deposit_withdraw.rs`:
  //   deposit:  owner, vault, margin, system_program, user_usdc_ata, vault_usdc_ata, token_program
  //   withdraw: owner, vault, margin, user_usdc_ata, vault_usdc_ata, token_program
  const keys = vaultCollateralAccountMetas({
    action: params.action,
    owner,
    vaultPda,
    marginPda,
    userUsdcAta,
    vaultUsdcAta,
  });

  const ix = new TransactionInstruction({
    programId: PRIME_VAULT_PROGRAM_ID,
    keys,
    data,
  });

  const { blockhash, lastValidBlockHeight } = await params.connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash });
  if (params.action === "deposit") {
    // Make sure the vault's USDC ATA exists (idempotent; no-op once created).
    tx.add(createAtaIdempotentIx(owner, vaultUsdcAta, vaultPda, MAINNET_USDC_MINT));
  }
  tx.add(ix);
  const serializedTxBase64 = tx
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");

  return {
    action: params.action,
    owner: owner.toBase58(),
    amountUsd: params.amountUsd,
    programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
    vaultPda: vaultPda.toBase58(),
    marginPda: marginPda.toBase58(),
    userUsdcAta: userUsdcAta.toBase58(),
    vaultUsdcAta: vaultUsdcAta.toBase58(),
    usdcMint: MAINNET_USDC_MINT.toBase58(),
    recentBlockhash: blockhash,
    lastValidBlockHeight,
    serializedTxBase64,
  };
}
