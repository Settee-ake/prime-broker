import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, type Connection } from "@solana/web3.js";
import { PRIME_VAULT_PROGRAM_ID } from "./solanaVault.js";
import { buildVaultCollateralTx, decodeVaultCollateralTx } from "./vaultTx.js";

const fakeConnection = {
  getLatestBlockhash: async () => ({
    blockhash: Keypair.generate().publicKey.toBase58(),
    lastValidBlockHeight: 1234,
  }),
} as unknown as Connection;

const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";

test("deposit tx matches prime-vault account order and round-trips through decode", async () => {
  const user = Keypair.generate();
  const built = await buildVaultCollateralTx({
    connection: fakeConnection,
    ownerAddress: user.publicKey.toBase58(),
    action: "deposit",
    amountUsd: 250,
  });
  const tx = Transaction.from(Buffer.from(built.serializedTxBase64, "base64"));
  const vaultIx = tx.instructions.find((ix) => ix.programId.equals(PRIME_VAULT_PROGRAM_ID))!;
  const keys = vaultIx.keys.map((k) => k.pubkey.toBase58());
  // owner, vault, margin, system, user_ata, vault_ata, token_program
  assert.deepEqual(keys, [
    built.owner,
    built.vaultPda,
    built.marginPda,
    SYSTEM,
    built.userUsdcAta,
    built.vaultUsdcAta,
    SPL_TOKEN,
  ]);
  assert.equal(built.lastValidBlockHeight, 1234);

  tx.sign(user);
  assert.ok(tx.verifySignatures());
  assert.deepEqual(decodeVaultCollateralTx(tx), {
    action: "deposit",
    owner: built.owner,
    amountUsd: 250,
  });
});

test("withdraw tx uses owner, vault, margin, user_ata, vault_ata, token_program", async () => {
  const user = Keypair.generate();
  const built = await buildVaultCollateralTx({
    connection: fakeConnection,
    ownerAddress: user.publicKey.toBase58(),
    action: "withdraw",
    amountUsd: 12.5,
  });
  const tx = Transaction.from(Buffer.from(built.serializedTxBase64, "base64"));
  assert.equal(tx.instructions.length, 1);
  const keys = tx.instructions[0].keys.map((k) => k.pubkey.toBase58());
  assert.deepEqual(keys, [
    built.owner,
    built.vaultPda,
    built.marginPda,
    built.userUsdcAta,
    built.vaultUsdcAta,
    SPL_TOKEN,
  ]);
  assert.equal(decodeVaultCollateralTx(tx)?.amountUsd, 12.5);
});
