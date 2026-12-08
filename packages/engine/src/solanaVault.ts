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
import { ONCHAIN_VENUE_CODE, decodeVaultConfig, type VaultConfig } from "./vaultConfig.js";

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

export function computeDiscriminant(name: string): Buffer {
  return crypto.createHash("sha256").update(name).digest().subarray(0, 8);
}

const IX_ATTEST_VENUE = computeDiscriminant("global:attest_venue_fill");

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
  private config: VaultConfig | null = null;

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
      paused: this.config?.paused ?? false,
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

      // The vault is initialized out of band by the program's upgrade authority
      // (`pnpm --filter engine vault:admin init`), never by the keeper at boot.
      const vaultInfo = await this.connection.getAccountInfo(this.vaultPda);
      if (!vaultInfo || vaultInfo.data[0] !== 1) {
        this.initError = `Vault config ${this.vaultPda.toBase58()} not initialized; run vault:admin init`;
        return;
      }
      this.config = decodeVaultConfig(vaultInfo.data);

      this.ready = true;
      this.initError = null;
    } catch (err) {
      this.ready = false;
      this.initError = err instanceof Error ? err.message : String(err);
    }
  }

  /** Latest decoded vault config (admin, guardian, timelock, pause, pending change). */
  async readVaultConfig(): Promise<VaultConfig | null> {
    try {
      const info = await this.connection.getAccountInfo(this.vaultPda, "confirmed");
      if (!info || info.data[0] !== 1) return null;
      this.config = decodeVaultConfig(info.data);
      return this.config;
    } catch {
      return this.config;
    }
  }

  /**
   * Records live venue fills on the owner's own margin PDA (one `attest_venue_fill` per
   * leg), so on-chain withdrawals are margin-checked against the positions the owner
   * really holds. `collateralDeltaUsd` is realized PnL minus fees for that leg.
   * Skips owners without an on-chain margin account and venues without an on-chain code.
   */
  async attestVenueFills(
    owner: string,
    symbol: string,
    fills: Array<{ venue: string; baseDelta: number; fillPrice: number; collateralDeltaUsd: number }>
  ): Promise<OnChainTxReceipt | null> {
    if (!this.ready) return null;
    let ownerKey: PublicKey;
    try {
      ownerKey = new PublicKey(owner);
    } catch {
      return null;
    }
    const account = await this.readMarginAccount(ownerKey);
    if (!account?.initialized) return null;
    const [marginPda] = deriveMarginPda(ownerKey);
    const marketId = SYMBOL_TO_MARKET_ID[symbol.toUpperCase()] ?? 0;
    let nonce = account.pacificaAttestationNonce;

    const tx = new Transaction();
    for (const f of fills) {
      const code = ONCHAIN_VENUE_CODE[f.venue];
      if (code === undefined || Math.abs(f.baseDelta) < 1e-9) continue;
      nonce += 1;
      // disc(8) + market_id u16 + venue_code u8 + base_delta i64 + fill_price u64 + pnl i64 + nonce u64
      const data = Buffer.alloc(8 + 2 + 1 + 8 + 8 + 8 + 8);
      IX_ATTEST_VENUE.copy(data, 0);
      data.writeUInt16LE(marketId, 8);
      data.writeUInt8(code, 10);
      data.writeBigInt64LE(BigInt(Math.round(f.baseDelta * 1_000_000)), 11);
      data.writeBigUInt64LE(BigInt(Math.round(f.fillPrice * 1_000_000)), 19);
      data.writeBigInt64LE(BigInt(Math.round(f.collateralDeltaUsd * 1_000_000)), 27);
      data.writeBigUInt64LE(BigInt(nonce), 35);
      tx.add(
        new TransactionInstruction({
          programId: PRIME_VAULT_PROGRAM_ID,
          keys: [
            { pubkey: this.keeper.publicKey, isSigner: true, isWritable: false },
            { pubkey: this.vaultPda, isSigner: false, isWritable: false },
            { pubkey: marginPda, isSigner: false, isWritable: true },
          ],
          data,
        })
      );
    }
    if (tx.instructions.length === 0) return null;
    const signature = await sendAndConfirmTransaction(this.connection, tx, [this.keeper], {
      commitment: "confirmed",
    });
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
