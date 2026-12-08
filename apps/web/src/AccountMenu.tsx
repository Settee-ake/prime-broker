import { useEffect, useRef, useState } from "react";
import { shortAddress, usePrimeAuth } from "./PrivyAuth";
import { fetchWalletBalances, type WalletBalances } from "./vaultFlow";

const fmt = (n: number | null | undefined, digits = 2) =>
  n === null || n === undefined ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: digits });

/**
 * Header account control: sign-up / log-in when signed out; when signed in, a menu with
 * the active trading wallet, wallet switcher (Privy embedded + linked external wallets),
 * wallet balances and the funding / deposit / export actions.
 */
export function AccountMenu(props: { onDeposit: () => void; onNotify: (text: string) => void }) {
  const auth = usePrimeAuth();
  const [open, setOpen] = useState(false);
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  useEffect(() => {
    if (!open || !auth.walletAddress) return;
    const ctrl = new AbortController();
    fetchWalletBalances(auth.walletAddress, ctrl.signal)
      .then(setBalances)
      .catch(() => {});
    return () => ctrl.abort();
  }, [open, auth.walletAddress]);

  if (!auth.ready) {
    return (
      <button className="bp-pill-secondary" disabled>
        Loading…
      </button>
    );
  }

  if (!auth.authenticated) {
    return (
      <>
        <button className="bp-pill-secondary" onClick={auth.login}>
          Log in
        </button>
        <button className="bp-pill-primary" onClick={auth.login}>
          {auth.privyConfigured ? "Sign up" : "Connect Wallet"}
        </button>
      </>
    );
  }

  const equityOf = (addr: string) => auth.profile?.wallets.find((w) => w.address === addr)?.equityUsd ?? null;

  return (
    <div className="bp-venue-menu-anchor" ref={ref}>
      <button className="bp-pill-secondary mono" onClick={() => setOpen((o) => !o)} title="Account and wallets">
        <span className={`bp-dot ${auth.walletPending ? "" : "green"}`} />
        {auth.walletPending ? "Creating wallet…" : auth.userLabel ?? shortAddress(auth.walletAddress)}
      </button>

      {open && (
        <div className="bp-venue-menu right bp-account-menu">
          <div className="bp-venue-menu-head">
            <span>{auth.email ?? "Wallet account"}</span>
            {auth.profile && (
              <span className="c-low" style={{ fontSize: 10.5, fontWeight: 500 }}>
                {auth.profile.authMode === "enforce" ? "Verified session" : "Demo mode"}
              </span>
            )}
          </div>

          <div className="bp-acct-section-label">Trading account</div>
          {auth.wallets.length === 0 && (
            <div className="bp-acct-row c-low">
              {auth.walletPending ? "Creating your Solana wallet…" : "No Solana wallet yet"}
            </div>
          )}
          {auth.wallets.map((w) => {
            const active = w.address === auth.walletAddress;
            const equity = equityOf(w.address);
            return (
              <button
                key={w.address}
                className={`bp-acct-row bp-acct-wallet ${active ? "active" : ""}`}
                onClick={() => auth.selectWallet(w.address)}
                title={w.address}
              >
                <span className={`bp-acct-radio ${active ? "on" : ""}`} />
                <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
                  <span style={{ fontWeight: 600 }}>{w.label}</span>
                  <span className="mono c-low" style={{ fontSize: 11 }}>
                    {shortAddress(w.address)}
                    {w.kind === "external" && !w.connected ? " · not connected" : ""}
                  </span>
                </span>
                <span className="mono" style={{ marginLeft: "auto", fontSize: 11.5 }}>
                  {equity !== null ? `$${fmt(equity)}` : ""}
                </span>
              </button>
            );
          })}

          {auth.walletAddress && (
            <>
              <div className="bp-acct-section-label">Wallet balance</div>
              <div className="bp-acct-row mono" style={{ justifyContent: "space-between" }}>
                <span>{fmt(balances?.usdc)} USDC</span>
                <span className="c-low">{fmt(balances?.sol, 4)} SOL</span>
              </div>
              {balances?.needsSolForFees && (
                <div className="bp-acct-row c-yellow" style={{ fontSize: 11 }}>
                  Add a little SOL (about 0.01) to pay Solana network fees.
                </div>
              )}
            </>
          )}

          <div className="bp-acct-actions">
            {auth.fundWallet && (
              <button className="bp-pill-primary" onClick={() => auth.fundWallet?.()}>
                Add funds
              </button>
            )}
            {auth.walletAddress && (
              <button
                className="bp-pill-secondary"
                onClick={() => {
                  setOpen(false);
                  props.onDeposit();
                }}
              >
                Deposit to vault
              </button>
            )}
            {auth.walletAddress && (
              <button
                className="bp-pill-secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(auth.walletAddress!);
                  props.onNotify("Wallet address copied. Send USDC (Solana) and a little SOL to it.");
                }}
              >
                Copy address
              </button>
            )}
            {auth.linkExternalWallet && (
              <button className="bp-pill-secondary" onClick={() => auth.linkExternalWallet?.()}>
                Connect external wallet
              </button>
            )}
            {auth.createEmbeddedWallet && !auth.walletPending && (
              <button className="bp-pill-secondary" onClick={() => auth.createEmbeddedWallet?.()}>
                Create Privy wallet
              </button>
            )}
            {auth.exportWallet && (
              <button className="bp-pill-secondary" onClick={() => auth.exportWallet?.()}>
                Export private key
              </button>
            )}
            <button
              className="bp-pill-secondary"
              onClick={() => {
                setOpen(false);
                void auth.logout();
              }}
            >
              Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
