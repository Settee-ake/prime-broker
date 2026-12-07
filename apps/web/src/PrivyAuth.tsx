import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";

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
  error: null,
});

export function usePrimeAuth() {
  return useContext(PrimeAuthContext);
}

function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout } = usePrivy();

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
      error: null,
    }),
    [ready, authenticated, walletAddress, userLabel, login, logout]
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
