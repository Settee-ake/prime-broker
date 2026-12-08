import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";

/** Signs serialized Solana transaction bytes and returns the signed bytes. */
export type TxSigner = (txBytes: Uint8Array) => Promise<Uint8Array>;

type SignTransactionFeature = {
  "solana:signTransaction": {
    signTransaction: (
      ...inputs: Array<{ account: WalletAccount; transaction: Uint8Array; chain?: string }>
    ) => Promise<Array<{ signedTransaction: Uint8Array }>>;
  };
};
type ConnectFeature = {
  "standard:connect": {
    connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly WalletAccount[] }>;
  };
};

function canSign(w: Wallet): w is Wallet & { features: SignTransactionFeature & Partial<ConnectFeature> } {
  return "solana:signTransaction" in w.features;
}

/**
 * Finds an installed Wallet Standard wallet (Phantom, Solflare, Backpack, ...) that
 * controls `address` and signs with it. Used when Privy isn't configured.
 */
export async function signWithStandardWallet(address: string, txBytes: Uint8Array): Promise<Uint8Array> {
  const wallets = getWallets().get().filter(canSign);
  if (wallets.length === 0) {
    throw new Error("No Solana wallet found. Install Phantom, Solflare or Backpack.");
  }
  for (const wallet of wallets) {
    let account = wallet.accounts.find((a) => a.address === address);
    if (!account && wallet.features["standard:connect"]) {
      try {
        const { accounts } = await wallet.features["standard:connect"].connect({ silent: true });
        account = accounts.find((a) => a.address === address);
      } catch {
        // wallet not authorized yet; try the next one
      }
    }
    if (!account) continue;
    const [out] = await wallet.features["solana:signTransaction"].signTransaction({
      account,
      transaction: txBytes,
      chain: "solana:mainnet",
    });
    return out.signedTransaction;
  }
  throw new Error(`No connected wallet controls ${address.slice(0, 6)}…`);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
