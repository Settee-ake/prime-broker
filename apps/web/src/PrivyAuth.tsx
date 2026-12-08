import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import {
  PrivyProvider,
  useConnectWallet,
  useIdentityToken,
  useLogin,
  usePrivy,
  type PrivyClientConfig,
} from "@privy-io/react-auth";
import {
  toSolanaWalletConnectors,
  useCreateWallet,
  useExportWallet,
  useFundWallet,
  useSignTransaction,
  useWallets,
} from "@privy-io/react-auth/solana";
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

export interface PrimeWallet {
  address: string;
  kind: "embedded" | "external";
  /** Display name, e.g. "Privy wallet", "Phantom". */
  label: string;
  /** True when the wallet can sign in this browser session right now. */
  connected: boolean;
}

/** Engine view of the signed-in user (GET /api/me). */
export interface PrimeProfile {
  userId: string;
  email: string | null;
  authMode: "enforce" | "demo";
  walletsVerified: boolean;
  wallets: Array<{ address: string; kind: "embedded" | "external"; hasAccount: boolean; equityUsd: number | null; marginPda: string }>;
}

export interface PrimeAuthState {
  ready: boolean;
  authenticated: boolean;
  privyConfigured: boolean;
  /** The wallet the engine account is keyed by (the active trading account). */
  walletAddress: string | null;
  walletKind: "embedded" | "external" | null;
  wallets: PrimeWallet[];
  selectWallet: (address: string) => void;
  userLabel: string | null;
  email: string | null;
  /** True while the embedded Solana wallet is being created after sign-up. */
  walletPending: boolean;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  /** Signs serialized tx bytes with the active Solana wallet (Privy embedded or external). */
  signTransaction: TxSigner | null;
  /** Opens Privy's wallet picker to link Phantom / Solflare / Backpack to this account. */
  linkExternalWallet: (() => void) | null;
  /** Creates the Privy embedded Solana wallet (for users who don't have one yet). */
  createEmbeddedWallet: (() => Promise<void>) | null;
  /** Shows Privy's secure key-export modal for the embedded wallet. */
  exportWallet: (() => Promise<void>) | null;
  /** Opens Privy's funding flow (card / exchange / transfer) to buy USDC into the active wallet. */
  fundWallet: ((amountUsd?: number) => Promise<void>) | null;
  profile: PrimeProfile | null;
  error: string | null;
  clearError: () => void;
}

const noop = async () => {};

const PrimeAuthContext = createContext<PrimeAuthState>({
  ready: true,
  authenticated: false,
  privyConfigured: false,
  walletAddress: null,
  walletKind: null,
  wallets: [],
  selectWallet: () => {},
  userLabel: null,
  email: null,
  walletPending: false,
  login: noop,
  logout: noop,
  signTransaction: null,
  linkExternalWallet: null,
  createEmbeddedWallet: null,
  exportWallet: null,
  fundWallet: null,
  profile: null,
  error: null,
  clearError: () => {},
});

export function usePrimeAuth() {
  return useContext(PrimeAuthContext);
}

export const shortAddress = (a?: string | null) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");

const SOLANA_CHAIN = "solana:mainnet" as const;

function isApiUrl(url: string) {
  return url.startsWith("/api/") || url.startsWith(`${window.location.origin}/api/`);
}

/**
 * Attaches the Privy access token (`Authorization: Bearer`) and identity token
 * (`privy-id-token`) to every same-origin `/api/*` request, so the engine can verify
 * the caller and which Solana wallets they own (see packages/engine/src/auth.ts).
 */
function useApiAuthHeaders(
  getAccessToken: () => Promise<string | null>,
  identityToken: string | null,
  authenticated: boolean
) {
  const idRef = useRef(identityToken);
  idRef.current = identityToken;
  useEffect(() => {
    if (!authenticated) return;
    const originalFetch = window.fetch;
    const patched: typeof window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!isApiUrl(url) || url.includes("/api/solana-rpc")) return originalFetch(input, init);
      // getAccessToken refreshes the token when it is close to expiry.
      const token = await getAccessToken().catch(() => null);
      if (!token) return originalFetch(input, init);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
      if (idRef.current && !headers.has("privy-id-token")) headers.set("privy-id-token", idRef.current);
      return originalFetch(input, { ...init, headers });
    };
    window.fetch = patched;
    return () => {
      if (window.fetch === patched) window.fetch = originalFetch;
    };
  }, [getAccessToken, authenticated]);
}

function walletLabel(kind: "embedded" | "external", clientType?: string) {
  if (kind === "embedded") return "Privy wallet";
  if (!clientType || clientType === "unknown") return "External wallet";
  return clientType.charAt(0).toUpperCase() + clientType.slice(1).replace(/_/g, " ");
}

function errorText(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  if (/exited|closed|cancel|rejected|denied/i.test(msg)) return null; // user closed a modal: not an error
  return msg;
}

function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy();
  const { identityToken } = useIdentityToken();
  useApiAuthHeaders(getAccessToken, identityToken, authenticated);

  const [error, setError] = useState<string | null>(null);
  const { login } = useLogin({
    onError: (code) => {
      const text = errorText(code);
      if (text && !/exited_auth_flow/.test(text)) setError(`Sign-in failed: ${text}`);
    },
  });
  const { connectWallet } = useConnectWallet({
    onError: (code) => {
      const text = errorText(code);
      if (text && !/exited/.test(text)) setError(`Wallet connection failed: ${text}`);
    },
  });
  const { wallets: connectedWallets, ready: walletsReady } = useWallets();
  const { signTransaction: privySignTransaction } = useSignTransaction();
  const { createWallet } = useCreateWallet();
  const { exportWallet } = useExportWallet();
  const { fundWallet } = useFundWallet();

  // All Solana wallets linked to the Privy user, embedded first.
  const wallets = useMemo<PrimeWallet[]>(() => {
    const out: PrimeWallet[] = [];
    for (const acct of user?.linkedAccounts ?? []) {
      if (acct.type !== "wallet" || !("chainType" in acct) || acct.chainType !== "solana") continue;
      if (out.some((w) => w.address === acct.address)) continue;
      const kind = acct.walletClientType === "privy" || acct.connectorType === "embedded" ? "embedded" : "external";
      out.push({
        address: acct.address,
        kind,
        label: walletLabel(kind, acct.walletClientType),
        connected: connectedWallets.some((w) => w.address === acct.address),
      });
    }
    return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "embedded" ? -1 : 1));
  }, [user?.linkedAccounts, connectedWallets]);

  // Active trading account: the user's last choice, else the embedded wallet, else the first linked one.
  const storageKey = user?.id ? `prime.activeWallet.${user.id}` : null;
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    setChosen(storageKey ? window.localStorage.getItem(storageKey) : null);
  }, [storageKey]);
  const active = wallets.find((w) => w.address === chosen) ?? wallets[0] ?? null;
  const selectWallet = useCallback(
    (address: string) => {
      setChosen(address);
      if (storageKey) window.localStorage.setItem(storageKey, address);
    },
    [storageKey]
  );

  // Safety net for createOnLogin: users who signed up before Solana wallets were enabled
  // (or whose creation was interrupted) get their embedded wallet now.
  const [walletPending, setWalletPending] = useState(false);
  const createAttempted = useRef<string | null>(null);
  const hasEmbedded = wallets.some((w) => w.kind === "embedded");
  useEffect(() => {
    if (!ready || !authenticated || !walletsReady || !user || wallets.length > 0) return;
    if (createAttempted.current === user.id) return;
    createAttempted.current = user.id;
    setWalletPending(true);
    createWallet()
      .catch((err) => {
        const text = errorText(err);
        if (text && !/already has/i.test(text)) setError(`Could not create your Solana wallet: ${text}`);
      })
      .finally(() => setWalletPending(false));
  }, [ready, authenticated, walletsReady, user, wallets.length, createWallet]);

  // Engine handshake: verifies the session server-side and maps wallets to engine accounts.
  const [profile, setProfile] = useState<PrimeProfile | null>(null);
  const walletKey = wallets.map((w) => w.address).join(",");
  useEffect(() => {
    if (!authenticated) {
      setProfile(null);
      return;
    }
    const ctrl = new AbortController();
    fetch(`/api/me${walletKey ? "?fresh=1" : ""}`, { signal: ctrl.signal })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (r.ok) setProfile(data as PrimeProfile);
        else if (r.status !== 401) setError(data.error ?? "Could not load your account");
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [authenticated, walletKey, identityToken]);

  const signTransaction = useMemo<TxSigner | null>(() => {
    if (!active) return null;
    return async (txBytes: Uint8Array) => {
      const wallet = connectedWallets.find((w) => w.address === active.address);
      if (!wallet) {
        if (active.kind === "external") {
          // Linked earlier but not connected in this browser session: ask the wallet to reconnect.
          connectWallet({ suggestedAddress: active.address, walletChainType: "solana-only" });
          throw new Error(`Reconnect ${active.label} (${shortAddress(active.address)}) and try again`);
        }
        return signWithStandardWallet(active.address, txBytes);
      }
      const { signedTransaction } = await privySignTransaction({
        transaction: txBytes,
        wallet,
        chain: SOLANA_CHAIN,
      });
      return signedTransaction;
    };
  }, [active, connectedWallets, privySignTransaction, connectWallet]);

  const email = user?.email?.address ?? user?.google?.email ?? profile?.email ?? null;

  const value = useMemo<PrimeAuthState>(
    () => ({
      ready,
      authenticated,
      privyConfigured: true,
      walletAddress: active?.address ?? null,
      walletKind: active?.kind ?? null,
      wallets,
      selectWallet,
      userLabel: email ?? (active ? shortAddress(active.address) : null),
      email,
      walletPending: walletPending || (authenticated && wallets.length === 0),
      login: async () => {
        setError(null);
        login();
      },
      logout: async () => {
        setProfile(null);
        await logout();
      },
      signTransaction,
      linkExternalWallet: authenticated
        ? () => connectWallet({ walletChainType: "solana-only" })
        : null,
      createEmbeddedWallet:
        authenticated && !hasEmbedded
          ? async () => {
              setWalletPending(true);
              try {
                await createWallet();
              } catch (err) {
                const text = errorText(err);
                if (text) setError(text);
              } finally {
                setWalletPending(false);
              }
            }
          : null,
      exportWallet:
        active?.kind === "embedded"
          ? async () => {
              try {
                await exportWallet({ address: active.address });
              } catch (err) {
                const text = errorText(err);
                if (text) setError(text);
              }
            }
          : null,
      fundWallet: active
        ? async (amountUsd?: number) => {
            try {
              await fundWallet({
                address: active.address,
                options: {
                  chain: SOLANA_CHAIN,
                  asset: "USDC",
                  amount: amountUsd ? String(amountUsd) : undefined,
                },
              });
            } catch (err) {
              const text = errorText(err);
              if (text) setError(`Funding unavailable: ${text}`);
            }
          }
        : null,
      profile,
      error,
      clearError: () => setError(null),
    }),
    [
      ready,
      authenticated,
      active,
      wallets,
      selectWallet,
      email,
      walletPending,
      login,
      logout,
      signTransaction,
      connectWallet,
      hasEmbedded,
      createWallet,
      exportWallet,
      fundWallet,
      profile,
      error,
    ]
  );

  return <PrimeAuthContext.Provider value={value}>{children}</PrimeAuthContext.Provider>;
}

/** Wallet-only mode when no Privy App ID is configured (local dev / judges without Privy). */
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
        setUserLabel(shortAddress(addr));
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Wallet rejected");
        return;
      }
    }
    // Consumer instant guest account backed by the live Prime Vault PDA
    setWalletAddress("Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG");
    setUserLabel("Prime Guest");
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
      walletKind: walletAddress ? "external" : null,
      wallets: walletAddress
        ? [{ address: walletAddress, kind: "external", label: "Browser wallet", connected: true }]
        : [],
      selectWallet: () => {},
      userLabel,
      email: null,
      walletPending: false,
      login,
      logout,
      signTransaction: walletAddress
        ? (txBytes: Uint8Array) => signWithStandardWallet(walletAddress, txBytes)
        : null,
      linkExternalWallet: null,
      createEmbeddedWallet: null,
      exportWallet: null,
      fundWallet: null,
      profile: null,
      error,
      clearError: () => setError(null),
    }),
    [walletAddress, userLabel, error]
  );

  return <PrimeAuthContext.Provider value={value}>{children}</PrimeAuthContext.Provider>;
}

function privyConfig(): PrivyClientConfig {
  // Browser RPC goes through the engine relay so the Helius key stays server-side.
  const rpcUrl =
    (import.meta.env.VITE_SOLANA_RPC_URL as string | undefined)?.trim() || `${window.location.origin}/api/solana-rpc`;
  const wsUrl =
    (import.meta.env.VITE_SOLANA_WS_URL as string | undefined)?.trim() || "wss://api.mainnet-beta.solana.com";
  return {
    appearance: {
      theme: "dark",
      accentColor: "#9945FF",
      logo: `${window.location.origin}/brand/pennysia-logo-dark-mode.svg`,
      landingHeader: "Sign in to Pennysia Prime",
      walletChainType: "solana-only",
      showWalletLoginFirst: false,
      walletList: ["detected_solana_wallets", "phantom", "solflare", "backpack", "jupiter", "wallet_connect_qr_solana"],
    },
    loginMethods: ["email", "google", "wallet"],
    // Every user gets a self-custodial Privy Solana wallet on sign-up, unless they signed in
    // with an external wallet (they can still add one later from the account menu).
    embeddedWallets: {
      solana: { createOnLogin: "users-without-wallets" },
    },
    // Phantom, Solflare, Backpack and any other Wallet Standard wallet.
    externalWallets: {
      solana: { connectors: toSolanaWalletConnectors() },
    },
    // Needed by the embedded wallet's signing UI.
    solana: {
      rpcs: {
        [SOLANA_CHAIN]: {
          rpc: createSolanaRpc(rpcUrl),
          rpcSubscriptions: createSolanaRpcSubscriptions(wsUrl),
          blockExplorerUrl: "https://explorer.solana.com",
        },
      },
    },
  };
}

export function PrimeAuthProvider({ children }: { children: ReactNode }) {
  const appId = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined)?.trim();
  const config = useMemo(() => (appId ? privyConfig() : null), [appId]);

  if (appId && config) {
    return (
      <PrivyProvider appId={appId} config={config}>
        <PrivyBridge>{children}</PrivyBridge>
      </PrivyProvider>
    );
  }

  return <FallbackWalletAuth>{children}</FallbackWalletAuth>;
}
