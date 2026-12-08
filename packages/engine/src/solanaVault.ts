import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { decodeEd25519SecretKey, signPacificaRequest } from "./connectors.js";

export const PRIME_VAULT_PROGRAM_ID = new PublicKey(
  process.env.PRIME_VAULT_PROGRAM_ID ??
    "4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h"
);

export const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL ?? "http://127.0.0.1:8899";

export function sanitizeRpcUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.split("?")[0] ?? url;
  }
}

export const SAFE_SOLANA_RPC_URL = sanitizeRpcUrl(SOLANA_RPC_URL);

export const SOLANA_CLUSTER = SOLANA_RPC_URL.includes("devnet")
  ? "devnet"
  : SOLANA_RPC_URL.includes("mainnet")
    ? "mainnet-beta"
    : "custom";

export const SYMBOL_TO_MARKET_ID: Record<string, number> = {
  SOL: 0,
  BTC: 1,
  ETH: 2,
  SUI: 3,
  HYPE: 4,
  AAVE: 5,
  DOGE: 6,
  XRP: 7,
};

function computeDiscriminant(name: string): Buffer {
  return crypto.createHash("sha256").update(name).digest().subarray(0, 8);
}

const IX_INIT_VAULT = computeDiscriminant("global:init_vault");
const IX_DEPOSIT = computeDiscriminant("global:deposit");
const IX_WITHDRAW = computeDiscriminant("global:withdraw");
const IX_ATTEST_PACIFICA = computeDiscriminant("global:attest_pacifica_fill");

export interface OnChainTxReceipt {
  signature: string;
  slot: number;
  explorerUrl: string;
  programId: string;
  pda: string;
  cluster: string;
}

export interface OnChainMarginSnapshot {
  initialized: boolean;
  owner: string;
  marginPda: string;
  vaultPda: string;
  phoenixAuthorityPda: string;
  collateralUsdc: number;
  realizedPnlUsdc: number;
  pacificaAttestationNonce: number;
  programId: string;
  cluster: string;
  rpcUrl: string;
  slot: number;
}

export interface PacificaLiveOrderResult {
  mode: "live_mainnet" | "live_testnet" | "attested_preview" | "simulated_book";
  orderId?: string;
  endpoint: string;
  signaturePreview: string;
  error?: string;
}

function loadOrCreateKeeperKeypair(): Keypair {
  // Hosted deployments (Render/Fly/Railway) inject the keeper key as a secret env var:
  // either a Solana CLI JSON byte array or a base58 secret key.
  const inline = process.env.SOLANA_KEEPER_SECRET_KEY?.trim();
  if (inline) {
    const bytes = inline.startsWith("[")
      ? Uint8Array.from(JSON.parse(inline) as number[])
      : decodeEd25519SecretKey(inline);
    return Keypair.fromSecretKey(bytes);
  }
  const keypairPath =
    process.env.SOLANA_KEYPAIR_PATH ??
    path.join(os.homedir(), ".config", "solana", "devnet-deployer.json");
  if (fs.existsSync(keypairPath)) {
    const raw = JSON.parse(fs.readFileSync(keypairPath, "utf8")) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(raw));
  }
  return Keypair.generate();
}

export function deriveVaultPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("prime_vault")],
    PRIME_VAULT_PROGRAM_ID
  );
}

export function deriveMarginPda(owner: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("margin"), owner.toBuffer()],
    PRIME_VAULT_PROGRAM_ID
  );
}

export function derivePhoenixAuthorityPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("phoenix_authority")],
    PRIME_VAULT_PROGRAM_ID
  );
}

export function explorerTxUrl(signature: string): string {
  if (SOLANA_CLUSTER === "devnet") {
    return `https://solscan.io/tx/${signature}?cluster=devnet`;
  }
  if (SOLANA_CLUSTER === "mainnet-beta") {
    return `https://solscan.io/tx/${signature}`;
  }
  return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(SOLANA_RPC_URL)}`;
}

export class SolanaPrimeVaultClient {
  readonly connection: Connection;
  readonly keeper: Keypair;
  readonly vaultPda: PublicKey;
  readonly phoenixAuthorityPda: PublicKey;
  private ready = false;
  private initError: string | null = null;
  private localNonce = 0;

  constructor() {
    this.connection = new Connection(SOLANA_RPC_URL, "confirmed");
    this.keeper = loadOrCreateKeeperKeypair();
    [this.vaultPda] = deriveVaultPda();
    [this.phoenixAuthorityPda] = derivePhoenixAuthorityPda();
  }

  get status() {
    return {
      ready: this.ready,
      initError: this.initError,
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      vaultPda: this.vaultPda.toBase58(),
      phoenixAuthorityPda: this.phoenixAuthorityPda.toBase58(),
      keeperPubkey: this.keeper.publicKey.toBase58(),
      marginPda: deriveMarginPda(this.keeper.publicKey)[0].toBase58(),
      cluster: SOLANA_CLUSTER,
      rpcUrl: SAFE_SOLANA_RPC_URL,
      pacificaLiveEnabled: Boolean(
        process.env.PACIFICA_AGENT_PRIVATE_KEY && process.env.PACIFICA_ACCOUNT
      ),
    };
  }

  /** Reads the vault PDA's USDC ATA balance on-chain (null if unavailable). */
  async readVaultUsdcBalance(): Promise<number | null> {
    if (!this.ready) return null;
    try {
      const mint = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
      const ata = PublicKey.findProgramAddressSync(
        [
          this.vaultPda.toBuffer(),
          new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(),
          mint.toBuffer(),
        ],
        new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
      )[0];
      const bal = await this.connection.getTokenAccountBalance(ata, "confirmed");
      return Number(bal.value.uiAmount ?? 0);
    } catch {
      return null;
    }
  }

  /** Publishes a short text attestation via the SPL Memo program, signed by the keeper. */
  async publishMemo(text: string): Promise<{ signature: string; explorerUrl: string } | null> {
    if (!this.ready) return null;
    const ix = new TransactionInstruction({
      programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
      keys: [{ pubkey: this.keeper.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from(text, "utf8"),
    });
    const signature = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(ix),
      [this.keeper],
      { commitment: "confirmed" }
    );
    return { signature, explorerUrl: explorerTxUrl(signature) };
  }

  async bootstrap(): Promise<void> {
    try {
      // Ensure keeper has SOL on localnet
      const bal = await this.connection.getBalance(this.keeper.publicKey);
      if (bal < 100_000_000 && SOLANA_CLUSTER === "custom") {
        const sig = await this.connection.requestAirdrop(
          this.keeper.publicKey,
          10_000_000_000
        );
        await this.connection.confirmTransaction(sig, "confirmed");
      }

      // Check program exists
      const progInfo = await this.connection.getAccountInfo(
        PRIME_VAULT_PROGRAM_ID
      );
      if (!progInfo || !progInfo.executable) {
        this.initError = `Program ${PRIME_VAULT_PROGRAM_ID.toBase58()} not deployed on ${SAFE_SOLANA_RPC_URL}`;
        return;
      }

      // Initialize vault PDA if not yet initialized
      const vaultInfo = await this.connection.getAccountInfo(this.vaultPda);
      if (!vaultInfo || vaultInfo.data[0] !== 1) {
        const data = Buffer.alloc(8 + 32 + 2 + 2 + 2);
        IX_INIT_VAULT.copy(data, 0);
        this.keeper.publicKey.toBuffer().copy(data, 8);
        data.writeUInt16LE(1000, 40); // 10% IM
        data.writeUInt16LE(500, 42); // 5% MM
        data.writeUInt16LE(150, 44); // 1.5% hedge basis buffer

        const ix = new TransactionInstruction({
          programId: PRIME_VAULT_PROGRAM_ID,
          keys: [
            { pubkey: this.keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: this.vaultPda, isSigner: false, isWritable: true },
            {
              pubkey: SystemProgram.programId,
              isSigner: false,
              isWritable: false,
            },
          ],
          data,
        });
        await sendAndConfirmTransaction(
          this.connection,
          new Transaction().add(ix),
          [this.keeper],
          { commitment: "confirmed" }
        );
      }

      // Sync nonce from existing margin PDA if present
      const snapshot = await this.readMarginAccount(this.keeper.publicKey);
      if (snapshot?.initialized) {
        this.localNonce = snapshot.pacificaAttestationNonce;
      }

      this.ready = true;
      this.initError = null;
    } catch (err) {
      this.ready = false;
      this.initError = err instanceof Error ? err.message : String(err);
    }
  }

  buildDepositInstruction(
    owner: PublicKey,
    amountUsdc: number
  ): TransactionInstruction {
    const [marginPda] = deriveMarginPda(owner);
    const data = Buffer.alloc(16);
    IX_DEPOSIT.copy(data, 0);
    data.writeBigUInt64LE(BigInt(Math.round(amountUsdc * 1_000_000)), 8);

    return new TransactionInstruction({
      programId: PRIME_VAULT_PROGRAM_ID,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        { pubkey: this.vaultPda, isSigner: false, isWritable: true },
        { pubkey: marginPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
  }

  buildWithdrawInstruction(
    owner: PublicKey,
    amountUsdc: number
  ): TransactionInstruction {
    const [marginPda] = deriveMarginPda(owner);
    const data = Buffer.alloc(16);
    IX_WITHDRAW.copy(data, 0);
    data.writeBigUInt64LE(BigInt(Math.round(amountUsdc * 1_000_000)), 8);

    return new TransactionInstruction({
      programId: PRIME_VAULT_PROGRAM_ID,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        { pubkey: this.vaultPda, isSigner: false, isWritable: true },
        { pubkey: marginPda, isSigner: false, isWritable: true },
      ],
      data,
    });
  }

  async submitDeposit(amountUsdc: number): Promise<OnChainTxReceipt | null> {
    if (!this.ready) return null;
    const [marginPda] = deriveMarginPda(this.keeper.publicKey);
    const ix = this.buildDepositInstruction(this.keeper.publicKey, amountUsdc);
    const signature = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(ix),
      [this.keeper],
      { commitment: "confirmed" }
    );
    const slot = await this.connection.getSlot("confirmed");
    return {
      signature,
      slot,
      explorerUrl: explorerTxUrl(signature),
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      pda: marginPda.toBase58(),
      cluster: SOLANA_CLUSTER,
    };
  }

  async submitWithdraw(amountUsdc: number): Promise<OnChainTxReceipt | null> {
    if (!this.ready) return null;
    const [marginPda] = deriveMarginPda(this.keeper.publicKey);
    const ix = this.buildWithdrawInstruction(this.keeper.publicKey, amountUsdc);
    const signature = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(ix),
      [this.keeper],
      { commitment: "confirmed" }
    );
    const slot = await this.connection.getSlot("confirmed");
    return {
      signature,
      slot,
      explorerUrl: explorerTxUrl(signature),
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      pda: marginPda.toBase58(),
      cluster: SOLANA_CLUSTER,
    };
  }

  async submitAttestPacificaFill(params: {
    symbol: string;
    baseDelta: number;
    fillPrice: number;
    realizedPnlDelta?: number;
  }): Promise<OnChainTxReceipt | null> {
    if (!this.ready) return null;
    const [marginPda] = deriveMarginPda(this.keeper.publicKey);

    // Ensure margin PDA exists on-chain before attesting
    const existing = await this.readMarginAccount(this.keeper.publicKey);
    if (!existing?.initialized) {
      await this.submitDeposit(25_000);
    }

    this.localNonce += 1;
    const marketId = SYMBOL_TO_MARKET_ID[params.symbol.toUpperCase()] ?? 0;

    // Layout: 8 (disc) + 2 (u16 market_id) + 8 (i64 base_delta_e6) + 8 (u64 fill_price_e6)
    //       + 8 (i64 realized_pnl_delta_e6) + 8 (u64 nonce) = 42 bytes
    const data = Buffer.alloc(42);
    IX_ATTEST_PACIFICA.copy(data, 0);
    data.writeUInt16LE(marketId, 8);
    data.writeBigInt64LE(BigInt(Math.round(params.baseDelta * 1_000_000)), 10);
    data.writeBigUInt64LE(BigInt(Math.round(params.fillPrice * 1_000_000)), 18);
    data.writeBigInt64LE(
      BigInt(Math.round((params.realizedPnlDelta ?? 0) * 1_000_000)),
      26
    );
    data.writeBigUInt64LE(BigInt(this.localNonce), 34);

    const ix = new TransactionInstruction({
      programId: PRIME_VAULT_PROGRAM_ID,
      keys: [
        { pubkey: this.keeper.publicKey, isSigner: true, isWritable: false },
        { pubkey: this.vaultPda, isSigner: false, isWritable: false },
        { pubkey: marginPda, isSigner: false, isWritable: true },
      ],
      data,
    });

    const signature = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(ix),
      [this.keeper],
      { commitment: "confirmed" }
    );
    const slot = await this.connection.getSlot("confirmed");
    return {
      signature,
      slot,
      explorerUrl: explorerTxUrl(signature),
      programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
      pda: marginPda.toBase58(),
      cluster: SOLANA_CLUSTER,
    };
  }

  async buildUnsignedDepositTransaction(
    ownerBase58: string,
    amountUsdc: number
  ): Promise<{ transactionBase64: string; marginPda: string; blockhash: string }> {
    const owner = new PublicKey(ownerBase58);
    const [marginPda] = deriveMarginPda(owner);
    const ix = this.buildDepositInstruction(owner, amountUsdc);
    const { blockhash } = await this.connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({
      recentBlockhash: blockhash,
      feePayer: owner,
    }).add(ix);
    return {
      transactionBase64: tx
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64"),
      marginPda: marginPda.toBase58(),
      blockhash,
    };
  }

  async readMarginAccount(
    owner: PublicKey = this.keeper.publicKey
  ): Promise<OnChainMarginSnapshot | null> {
    try {
      const [marginPda] = deriveMarginPda(owner);
      const info = await this.connection.getAccountInfo(marginPda, "confirmed");
      const slot = await this.connection.getSlot("confirmed");
      if (!info || info.data.length < 57) return null;
      const buf = info.data;
      const initialized = buf[0] === 1;
      const ownerPubkey = new PublicKey(buf.subarray(1, 33)).toBase58();
      const collateralUsdc = Number(buf.readBigInt64LE(33)) / 1_000_000;
      const realizedPnlUsdc = Number(buf.readBigInt64LE(41)) / 1_000_000;
      const pacificaAttestationNonce = Number(buf.readBigUInt64LE(49));
      return {
        initialized,
        owner: ownerPubkey,
        marginPda: marginPda.toBase58(),
        vaultPda: this.vaultPda.toBase58(),
        phoenixAuthorityPda: this.phoenixAuthorityPda.toBase58(),
        collateralUsdc,
        realizedPnlUsdc,
        pacificaAttestationNonce,
        programId: PRIME_VAULT_PROGRAM_ID.toBase58(),
        cluster: SOLANA_CLUSTER,
        rpcUrl: SOLANA_RPC_URL,
        slot,
      };
    } catch {
      return null;
    }
  }
}

/**
 * Executes a real signed Pacifica Testnet market order if `PACIFICA_AGENT_PRIVATE_KEY`
 * and `PACIFICA_ACCOUNT` are set; otherwise returns a signed-payload preview so the
 * hackathon demo works seamlessly with or without live keys.
 */
export async function executePacificaLeg(params: {
  symbol: string;
  side: "buy" | "sell";
  size: number;
}): Promise<PacificaLiveOrderResult> {
  const endpoint =
    process.env.PACIFICA_API_BASE ??
    process.env.PACIFICA_TESTNET_API ??
    "https://test-api.pacifica.fi/api/v1";
  const agentPrivateKey = process.env.PACIFICA_AGENT_PRIVATE_KEY;
  const account = process.env.PACIFICA_ACCOUNT;

  if (!agentPrivateKey || !account) {
    return {
      mode: "simulated_book",
      endpoint: `${endpoint}/orders/create_market`,
      signaturePreview: "Set PACIFICA_ACCOUNT + PACIFICA_AGENT_PRIVATE_KEY for live testnet fills",
    };
  }

  // A Solana base58 secret key embeds the Ed25519 public key in its last 32 bytes,
  // so the single key Pacifica's UI generates is enough — PACIFICA_AGENT_WALLET is optional.
  const agentWallet =
    process.env.PACIFICA_AGENT_WALLET ??
    Keypair.fromSecretKey(decodeEd25519SecretKey(agentPrivateKey)).publicKey.toBase58();

  const signed = signPacificaRequest({
    type: "create_market_order",
    account,
    agentWallet,
    secretKeyBase58: agentPrivateKey,
    data: {
      symbol: params.symbol.toUpperCase(),
      amount: params.size.toFixed(4),
      side: params.side === "buy" ? "bid" : "ask",
      slippage_percent: "0.5",
      reduce_only: false,
    },
  });

  const isTestnet = endpoint.includes("test-api");
  const liveLabel = isTestnet ? "live_testnet" : "live_mainnet";

  try {
    const res = await fetch(`${endpoint}/orders/create_market`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(signed),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as {
      success?: boolean;
      data?: { order_id?: string | number };
      error?: string;
    };
    const errText = body.success === false ? body.error ?? `HTTP ${res.status}` : undefined;
    // If the user hasn't deposited USDC on Pacifica yet, fall back cleanly to attested preview mode
    if (errText && /not found|insufficient/i.test(errText)) {
      return {
        mode: "attested_preview",
        endpoint: `${endpoint}/orders/create_market`,
        signaturePreview: `${String(signed.signature).slice(0, 20)}...`,
      };
    }
    return {
      mode: liveLabel,
      orderId: body.data?.order_id ? String(body.data.order_id) : undefined,
      endpoint: `${endpoint}/orders/create_market`,
      signaturePreview: `${String(signed.signature).slice(0, 20)}...`,
      error: errText,
    };
  } catch (err) {
    return {
      mode: "attested_preview",
      endpoint: `${endpoint}/orders/create_market`,
      signaturePreview: `${String(signed.signature).slice(0, 20)}...`,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
