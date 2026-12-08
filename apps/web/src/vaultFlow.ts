import { base64ToBytes, bytesToBase64, type TxSigner } from "./walletSigner";

export interface WalletBalances {
  owner: string;
  sol: number | null;
  usdc: number | null;
  needsSolForFees: boolean;
}

export async function fetchWalletBalances(owner: string, signal?: AbortSignal): Promise<WalletBalances | null> {
  const res = await fetch(`/api/wallet/balances?owner=${encodeURIComponent(owner)}`, { signal });
  if (!res.ok) return null;
  return (await res.json()) as WalletBalances;
}

export interface VaultTxResult {
  signature: string;
  explorerUrl: string;
  account?: unknown;
}

/**
 * Wallet-signed prime-vault deposit/withdraw: the engine builds the unsigned USDC
 * transaction, the user's wallet (Privy embedded or external) signs it in the browser,
 * and the engine broadcasts, confirms and credits the ledger once per signature.
 */
export async function signAndSubmitVaultTx(p: {
  owner: string;
  action: "deposit" | "withdraw";
  amountUsd: number;
  sign: TxSigner;
}): Promise<VaultTxResult> {
  const built = await fetch("/api/vault/build-tx", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ owner: p.owner, action: p.action, amountUsd: p.amountUsd }),
  }).then(async (r) => ({ ok: r.ok, data: await r.json() }));
  if (!built.ok || !built.data.serializedTxBase64) {
    throw new Error(built.data.error ?? "Could not build the vault transaction");
  }
  const signed = await p.sign(base64ToBytes(built.data.serializedTxBase64));
  const res = await fetch("/api/vault/submit-tx", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      owner: p.owner,
      signedTxBase64: bytesToBase64(signed),
      lastValidBlockHeight: built.data.lastValidBlockHeight,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Broadcast failed");
  return data as VaultTxResult;
}
