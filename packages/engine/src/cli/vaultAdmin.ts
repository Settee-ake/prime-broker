/**
 * Prime Vault admin CLI.
 *
 *   pnpm --filter @prime-broker/engine vault:admin <command> [--flag value ...]
 *
 * Commands
 *   status                     Decode the on-chain vault config (admin, guardian, timelock, pause, pending change).
 *   init                       One-time init. Signed by the program's upgrade authority (--authority keypair.json).
 *                              Flags: --admin <squads vault> --guardian <pubkey> --keeper <pubkey>
 *                                     [--timelock 86400] [--max-pnl 50000] [--im 1000] [--mm 500] [--hedge 150]
 *   pause | unpause            Signed by --signer keypair.json (guardian or admin may pause; only admin unpauses).
 *                              Without --signer, printed for Squads (admin, or --as guardian).
 *   propose                    Timelocked config change. Prints an unsigned transaction for the Squads admin
 *                              to import (Squads → Transactions → Import). Same flags as init, plus --penalty.
 *                              Omitted flags keep their current on-chain value.
 *   apply                      Applies a pending change after its timelock. Anyone can pay: --signer keypair.json.
 *   cancel                     Vetoes a pending change. Signed by --signer (guardian), or printed for Squads (admin).
 *
 * Env: SOLANA_RPC_URL (required), PRIME_VAULT_PROGRAM_ID (defaults to the repo's program id).
 */
import fs from "node:fs";
import bs58 from "bs58";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { PRIME_VAULT_PROGRAM_ID, computeDiscriminant, deriveVaultPda } from "../solanaVault.js";
import {
  decodeVaultConfig,
  encodeConfigProposal,
  encodeInitVaultParams,
  programDataAddress,
  type VaultConfig,
} from "../vaultConfig.js";

const [command, ...rest] = process.argv.slice(2);
const flags: Record<string, string> = {};
for (let i = 0; i < rest.length; i += 2) {
  if (!rest[i]?.startsWith("--")) throw new Error(`Unexpected argument ${rest[i]}`);
  flags[rest[i].slice(2)] = rest[i + 1];
}

const rpc = process.env.SOLANA_RPC_URL;
if (!rpc) throw new Error("Set SOLANA_RPC_URL");
const connection = new Connection(rpc, "confirmed");
const [vaultPda] = deriveVaultPda();

const loadKeypair = (file?: string) => {
  if (!file) throw new Error("Pass a keypair file, e.g. --signer ~/.config/solana/guardian.json");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")) as number[]));
};
const pubkey = (v: string | undefined, name: string) => {
  if (!v) throw new Error(`--${name} is required`);
  return new PublicKey(v);
};
const num = (v: string | undefined, fallback: number) => (v === undefined ? fallback : Number(v));

function ix(name: string, keys: TransactionInstruction["keys"], payload: Buffer = Buffer.alloc(0)) {
  return new TransactionInstruction({
    programId: PRIME_VAULT_PROGRAM_ID,
    keys,
    data: Buffer.concat([computeDiscriminant(`global:${name}`), payload]),
  });
}

async function readConfig(): Promise<VaultConfig> {
  const info = await connection.getAccountInfo(vaultPda, "confirmed");
  if (!info || info.data[0] !== 1) throw new Error(`Vault ${vaultPda.toBase58()} is not initialized`);
  return decodeVaultConfig(info.data);
}

async function send(instruction: TransactionInstruction, signer: Keypair) {
  const sig = await sendAndConfirmTransaction(connection, new Transaction().add(instruction), [signer], {
    commitment: "confirmed",
  });
  console.log(`confirmed: ${sig}`);
}

/** Unsigned tx for a multisig (Squads) to import and approve. */
async function printForMultisig(instruction: TransactionInstruction, feePayer: PublicKey) {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer, recentBlockhash: blockhash }).add(instruction);
  console.log("Import this transaction into Squads (base58 message):");
  console.log(bs58.encode(tx.serializeMessage()));
  console.log("\nInstruction (for manual builders):");
  console.log(
    JSON.stringify(
      {
        programId: instruction.programId.toBase58(),
        keys: instruction.keys.map((k) => ({ ...k, pubkey: k.pubkey.toBase58() })),
        dataBase58: bs58.encode(instruction.data),
      },
      null,
      2
    )
  );
}

async function main() {
  switch (command) {
    case "status": {
      const cfg = await readConfig();
      console.log(JSON.stringify({ programId: PRIME_VAULT_PROGRAM_ID.toBase58(), vaultPda: vaultPda.toBase58(), ...cfg }, null, 2));
      if (cfg.pending) {
        const wait = cfg.pending.eta - Math.floor(Date.now() / 1000);
        console.log(wait > 0 ? `pending change applies in ${(wait / 3600).toFixed(1)}h` : "pending change can be applied now");
      }
      return;
    }
    case "init": {
      const authority = loadKeypair(flags.authority);
      const params = encodeInitVaultParams({
        keeper: pubkey(flags.keeper, "keeper"),
        admin: pubkey(flags.admin, "admin"),
        guardian: pubkey(flags.guardian, "guardian"),
        initialMarginBps: num(flags.im, 1000),
        maintenanceMarginBps: num(flags.mm, 500),
        hedgeBasisBufferBps: num(flags.hedge, 150),
        timelockSecs: num(flags.timelock, 86_400),
        maxAttestedPnlUsdc: num(flags["max-pnl"], 50_000),
      });
      await send(
        ix(
          "init_vault",
          [
            { pubkey: authority.publicKey, isSigner: true, isWritable: true },
            { pubkey: vaultPda, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: programDataAddress(PRIME_VAULT_PROGRAM_ID), isSigner: false, isWritable: false },
          ],
          params
        ),
        authority
      );
      return;
    }
    case "pause":
    case "unpause": {
      const data = Buffer.from([command === "pause" ? 1 : 0]);
      const keys = (authority: PublicKey) => [
        { pubkey: authority, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
      ];
      if (flags.signer) {
        const signer = loadKeypair(flags.signer);
        await send(ix("set_paused", keys(signer.publicKey), data), signer);
      } else {
        // No local key: print it for the Squads multisig that holds the role
        // (--as guardian when the guardian is itself a Squads vault, e.g. 1-of-N with Ledgers).
        const cur = await readConfig();
        const authority = new PublicKey(flags.as === "guardian" ? cur.guardian : cur.admin);
        await printForMultisig(ix("set_paused", keys(authority), data), authority);
      }
      return;
    }
    case "propose": {
      const cur = await readConfig();
      const proposal = encodeConfigProposal({
        admin: new PublicKey(flags.admin ?? cur.admin),
        keeper: new PublicKey(flags.keeper ?? cur.keeper),
        guardian: new PublicKey(flags.guardian ?? cur.guardian),
        initialMarginBps: num(flags.im, cur.initialMarginBps),
        maintenanceMarginBps: num(flags.mm, cur.maintenanceMarginBps),
        hedgeBasisBufferBps: num(flags.hedge, cur.hedgeBasisBufferBps),
        liquidationPenaltyBps: num(flags.penalty, cur.liquidationPenaltyBps),
        timelockSecs: num(flags.timelock, cur.timelockSecs),
        maxAttestedPnlUsdc: num(flags["max-pnl"], cur.maxAttestedPnlUsdc),
      });
      const admin = new PublicKey(cur.admin);
      await printForMultisig(
        ix(
          "propose_config",
          [
            { pubkey: admin, isSigner: true, isWritable: false },
            { pubkey: vaultPda, isSigner: false, isWritable: true },
          ],
          proposal
        ),
        admin
      );
      return;
    }
    case "apply": {
      const payer = loadKeypair(flags.signer);
      await send(
        ix("apply_config", [
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
        ]),
        payer
      );
      return;
    }
    case "cancel": {
      const cur = await readConfig();
      if (flags.signer) {
        const signer = loadKeypair(flags.signer);
        await send(
          ix("cancel_config", [
            { pubkey: signer.publicKey, isSigner: true, isWritable: false },
            { pubkey: vaultPda, isSigner: false, isWritable: true },
          ]),
          signer
        );
      } else {
        const admin = new PublicKey(cur.admin);
        await printForMultisig(
          ix("cancel_config", [
            { pubkey: admin, isSigner: true, isWritable: false },
            { pubkey: vaultPda, isSigner: false, isWritable: true },
          ]),
          admin
        );
      }
      return;
    }
    default:
      console.log("Usage: vault:admin <status|init|pause|unpause|propose|apply|cancel> [--flag value]");
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
