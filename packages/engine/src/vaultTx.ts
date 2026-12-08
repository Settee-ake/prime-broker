import { createHash } from "node:crypto";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { PRIME_VAULT_PROGRAM_ID, deriveMarginPda, deriveVaultPda } from "./solanaVault.js";

const MAINNET_USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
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

  const keys =
    params.action === "deposit"
      ? [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
          { pubkey: marginPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: userUsdcAta, isSigner: false, isWritable: true },
          { pubkey: vaultUsdcAta, isSigner: false, isWritable: true },
        ]
      : [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
          { pubkey: marginPda, isSigner: false, isWritable: true },
          { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: vaultUsdcAta, isSigner: false, isWritable: true },
          { pubkey: userUsdcAta, isSigner: false, isWritable: true },
        ];

  const ix = new TransactionInstruction({
    programId: PRIME_VAULT_PROGRAM_ID,
    keys,
    data,
  });

  const { blockhash } = await params.connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash }).add(ix);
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
    serializedTxBase64,
  };
}
