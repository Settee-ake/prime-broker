import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { signWithStandardWallet, type TxSigner } from "./walletSigner";

interface SolanaWalletProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toString(): string };
  connect: () => Promise<{ publicKey: { toString(): string } }>;
  disconnect?: () => Promise<void>;
}

declare global {
  interface Window {
    solana?: SolanaWalletProvider;
    solflare?: SolanaWalletProvider;
  }
}

export interface PrimeAuthState {
  ready: boolean;
  authenticated: boolean;
  privyConfigured: boolean;
  walletAddress: string | null;
  userLabel: string | null;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  /** Signs serialized tx bytes with the user's Solana wallet (Privy embedded or external). */
  signTransaction: TxSigner | null;
  error: string | null;
}

const PrimeAuthContext = createContext<PrimeAuthState>({
  ready: true,
  authenticated: false,
  privyConfigured: false,
  walletAddress: null,
  userLabel: null,
  login: async () => {},
  logout: async () => {},
  signTransaction: null,
  error: null,
});

export function usePrimeAuth() {
  return useContext(PrimeAuthContext);
}

/**
 * Attaches the Privy access token to every same-origin `/api/*` request so the
 * engine's write-route auth (PRIME_AUTH_MODE=enforce) can verify the caller.
 */
function useApiAuthHeader(getAccessToken: () => Promise<string | null>, authenticated: boolean) {
  useEffect(() => {
    if (!authenticated) return;
    const originalFetch = window.fetch;
    const patched: typeof window.fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const isApi =
        url.startsWith("/api/") || url.startsWith(`${window.location.origin}/api/`);
      if (!isApi) return originalFetch(input, init);
      const token = await getAccessToken().catch(() => null);
      if (!token) return originalFetch(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      );
      if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
      return originalFetch(input, { ...init, headers });
    };
    window.fetch = patched;
    return () => {
      if (window.fetch === patched) window.fetch = originalFetch;
    };
  }, [getAccessToken, authenticated]);
}

function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  useApiAuthHeader(getAccessToken, authenticated);
  const { wallets } = useWallets();
  const { signTransaction: privySignTransaction } = useSignTransaction();

  const solanaWallet = user?.linkedAccounts?.find(
    (a) =>
      a.type === "wallet" &&
      "chainType" in a &&
      a.chainType === "solana" &&
      "address" in a
  );
  const walletAddress =
    solanaWallet && "address" in solanaWallet
      ? String(solanaWallet.address)
      : user?.wallet?.address ?? null;
  const userLabel =
    user?.email?.address ??
    (walletAddress
      ? `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`
      : null);

  const value = useMemo<PrimeAuthState>(
    () => ({
      ready,
      authenticated,
      privyConfigured: true,
      walletAddress,
      userLabel,
      login: async () => {
        login();
      },
      logout: async () => {
        await logout();
      },
      signTransaction: walletAddress
        ? async (txBytes: Uint8Array) => {
            const wallet = wallets.find((w) => w.address === walletAddress) ?? wallets[0];
            if (!wallet) return signWithStandardWallet(walletAddress, txBytes);
            const { signedTransaction } = await privySignTransaction({
              transaction: txBytes,
              wallet,
              chain: "solana:mainnet",
            });
            return signedTransaction;
          }
        : null,
      error: null,
    }),
    [ready, authenticated, walletAddress, userLabel, login, logout, wallets, privySignTransaction]
  );

  return (
    <PrimeAuthContext.Provider value={value}>
      {children}
    </PrimeAuthContext.Provider>
  );
}

function FallbackWalletAuth({ children }: { children: ReactNode }) {
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const login = async () => {
    setError(null);
    const provider = window.solana ?? window.solflare;
    if (provider) {
      try {
        const res = await provider.connect();
        const addr = res.publicKey.toString();
        setWalletAddress(addr);
        setUserLabel(`${addr.slice(0, 6)}...${addr.slice(-4)}`);
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Wallet rejected");
        return;
      }
    }
    // Consumer instant guest account backed by the live Prime Vault PDA
    setWalletAddress("Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG");
    setUserLabel("Prime Guest (Privy Ready)");
  };

  const logout = async () => {
    const provider = window.solana ?? window.solflare;
    try {
      await provider?.disconnect?.();
    } catch {
      // ignore
    }
    setWalletAddress(null);
    setUserLabel(null);
    setError(null);
  };

  const value = useMemo<PrimeAuthState>(
    () => ({
      ready: true,
      authenticated: Boolean(walletAddress),
      privyConfigured: false,
      walletAddress,
      userLabel,
      login,
      logout,
      signTransaction: walletAddress
        ? (txBytes: Uint8Array) => signWithStandardWallet(walletAddress, txBytes)
        : null,
      error,
    }),
    [walletAddress, userLabel, error]
  );

  return (
    <PrimeAuthContext.Provider value={value}>
      {children}
    </PrimeAuthContext.Provider>
  );
}

export function PrimeAuthProvider({ children }: { children: ReactNode }) {
  const appId = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined)?.trim();

  if (appId) {
    return (
      <PrivyProvider
        appId={appId}
        config={{
          appearance: {
            theme: "dark",
            accentColor: "#9945FF",
            logo: `${window.location.origin}/brand/pennysia-logo-dark-mode.svg`,
            landingHeader: "Sign in to Pennysia Prime",
            walletChainType: "solana-only",
          },
          loginMethods: ["email", "google", "wallet"],
          embeddedWallets: {
            solana: {
              createOnLogin: "users-without-wallets",
            },
          },
        }}
      >
        <PrivyBridge>{children}</PrivyBridge>
      </PrivyProvider>
    );
  }

  return <FallbackWalletAuth>{children}</FallbackWalletAuth>;
}
