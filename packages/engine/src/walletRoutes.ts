import type { Request, Response } from "express";
import { PublicKey, type Connection } from "@solana/web3.js";

export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Lamports a wallet should keep for fees + rent of a USDC token account. */
export const MIN_SOL_FOR_FEES = 0.005;

export interface WalletBalances {
  owner: string;
  sol: number | null;
  usdc: number | null;
  /** True when the wallet holds too little SOL to pay for a vault transaction. */
  needsSolForFees: boolean;
  usdcMint: string;
}

export async function readWalletBalances(connection: Connection, owner: string): Promise<WalletBalances> {
  let pk: PublicKey;
  try {
    pk = new PublicKey(owner);
  } catch {
    throw new Error("owner must be a Solana address");
  }
  const [solRes, usdcRes] = await Promise.allSettled([
    connection.getBalance(pk, "confirmed"),
    connection.getParsedTokenAccountsByOwner(pk, { mint: new PublicKey(MAINNET_USDC_MINT) }, "confirmed"),
  ]);
  const sol = solRes.status === "fulfilled" ? solRes.value / 1e9 : null;
  const usdc =
    usdcRes.status === "fulfilled"
      ? usdcRes.value.value.reduce((sum, acc) => {
          const amt = (acc.account.data as { parsed?: { info?: { tokenAmount?: { uiAmount?: number } } } }).parsed
            ?.info?.tokenAmount?.uiAmount;
          return sum + (amt ?? 0);
        }, 0)
      : null;
  return {
    owner,
    sol,
    usdc,
    needsSolForFees: sol !== null && sol < MIN_SOL_FOR_FEES,
    usdcMint: MAINNET_USDC_MINT,
  };
}

/** JSON-RPC methods the browser may call through the relay. */
export const RPC_RELAY_METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getEpochInfo",
  "getFeeForMessage",
  "getGenesisHash",
  "getHealth",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSlot",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTransaction",
  "getVersion",
  "isBlockhashValid",
  "sendTransaction",
  "simulateTransaction",
]);

type RpcCall = { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };

function relayError(id: unknown, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } };
}

export function createSolanaRpcRelay(getUpstream: () => string | undefined) {
  return async (req: Request, res: Response) => {
    const body = req.body as RpcCall | RpcCall[];
    const calls = Array.isArray(body) ? body : [body];
    if (calls.length === 0 || calls.length > 20) {
      return res.status(400).json(relayError(null, "Expected 1-20 JSON-RPC calls"));
    }
    const blocked = calls.find((c) => typeof c?.method !== "string" || !RPC_RELAY_METHODS.has(c.method));
    if (blocked) {
      return res.status(403).json(relayError(blocked?.id, `RPC method not allowed: ${String(blocked?.method)}`));
    }
    const upstream = getUpstream();
    if (!upstream || !/^https?:\/\//.test(upstream)) {
      return res.status(503).json(relayError(null, "Solana RPC is not configured on the server"));
    }
    try {
      const resp = await fetch(upstream, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      res.status(resp.status).type("application/json").send(await resp.text());
    } catch (err) {
      res.status(502).json(relayError(null, err instanceof Error ? err.message : String(err)));
    }
  };
}
