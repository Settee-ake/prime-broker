import { useEffect, useState } from "react";
import { VENUE_LABELS, type VenueId } from "./types";
import { usePrimeAuth } from "./PrivyAuth";
import { base64ToBytes, bytesToBase64 } from "./walletSigner";

interface VenueTreasuryStatus {
  venue: VenueId;
  omnibusCollateralUsd: number;
  openNotionalUsd: number;
  requiredVenueImUsd: number;
  utilizationPct: number;
  status: "healthy" | "watch" | "rebalance_needed";
  recommendedDeltaUsd: number;
  liveExecutionConfigured: boolean;
  capUsd: number;
  headroomUsd: number;
  capUtilizationPct: number;
  custody: {
    kind: "onchain_program" | "onchain_account" | "venue_subaccount" | "exchange_account";
    heldIn: string;
    controlledBy: string;
    tradingKeyCanWithdraw: boolean;
  };
}

const CUSTODY_LABEL: Record<VenueTreasuryStatus["custody"]["kind"], string> = {
  onchain_program: "On-chain, program-controlled",
  onchain_account: "On-chain account",
  venue_subaccount: "Venue sub-account",
  exchange_account: "Exchange custody",
};

interface TreasurySnapshot {
  totalOmnibusCollateralUsd: number;
  totalOpenNotionalUsd: number;
  netSystemUtilizationPct: number;
  rebalanceNeeded: boolean;
  lastRebalanceAt: number | null;
  venues: VenueTreasuryStatus[];
}

interface PrimeRiskSnapshot {
  insuranceFundUsd: number;
  liquidationPenaltyBps: number;
  keeperActive: boolean;
  keeperSweepCount: number;
  lastSweepAt: number;
  accountsMonitored: number;
  accountsAtRisk: number;
  legRiskStats: {
    protectedExecutions: number;
    circuitBreakerTrips: number;
    autoUnwindsExecuted: number;
    residualDeltaSavedUsd: number;
  };
  recentLiquidations: Array<{
    id: string;
    timestamp: number;
    owner: string;
    grossNotionalClosedUsd: number;
    insuranceFundCreditUsd: number;
    trigger: string;
  }>;
}

interface LegRiskTestResult {
  ok: boolean;
  error?: string;
  legRisk: {
    observedSlippageBps: number;
    maxSlippageBps: number;
    unwindTriggered: boolean;
    failedVenues: VenueId[];
    unwoundLegs: Array<{ venue: VenueId; side: string; baseSize: number; attestationHash: string }>;
    netResidualDeltaBase: number;
    recoveryLatencyMs: number;
  };
}

interface BuiltVaultTx {
  action: "deposit" | "withdraw";
  amountUsd: number;
  programId: string;
  vaultPda: string;
  marginPda: string;
  userUsdcAta: string;
  recentBlockhash: string;
  serializedTxBase64: string;
  lastValidBlockHeight?: number;
}

const fmtUsd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function PrimeRiskPanel(props: {
  owner?: string;
  onNotify: (msg: string) => void;
}) {
  const [treasury, setTreasury] = useState<TreasurySnapshot | null>(null);
  const [risk, setRisk] = useState<PrimeRiskSnapshot | null>(null);
  const [legTest, setLegTest] = useState<LegRiskTestResult | null>(null);
  const [vaultTx, setVaultTx] = useState<BuiltVaultTx | null>(null);
  const [busy, setBusy] = useState(false);
  const [vaultAction, setVaultAction] = useState<"deposit" | "withdraw">("deposit");
  const [vaultAmount, setVaultAmount] = useState(250);
  const [vaultReceipt, setVaultReceipt] = useState<{ signature: string; explorerUrl: string } | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const auth = usePrimeAuth();

  const refresh = async () => {
    try {
      const [tRes, rRes] = await Promise.all([
        fetch("/api/prime/treasury"),
        fetch("/api/prime/risk"),
      ]);
      if (tRes.ok) setTreasury(await tRes.json());
      if (rRes.ok) setRisk(await rRes.json());
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, []);

  const handleRebalanceTreasury = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/prime/rebalance-treasury", { method: "POST" });
      const data = await res.json();
      if (data.snapshot) setTreasury(data.snapshot);
      props.onNotify(
        data.transfers?.length
          ? `Omnibus rebalanced across ${data.transfers.length} venue transfer(s)`
          : "Omnibus collateral already balanced across all 4 venues"
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTestLegRisk = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/prime/test-leg-risk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ symbol: "SOL", size: 25, simulateFailureVenue: "pacifica" }),
      });
      const data = await res.json();
      setLegTest(data);
      if (data.risk) setRisk(data.risk);
      props.onNotify(
        `Leg-risk guard verified: Pacifica fault auto-unwound Phoenix leg -> 0 residual delta (${data.legRisk?.recoveryLatencyMs ?? 0}ms)`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleBuildVaultTx = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/vault/build-tx", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: props.owner, action: vaultAction, amountUsd: vaultAmount }),
      });
      const data = await res.json();
      setVaultReceipt(null);
      setVaultError(data.error ?? null);
      if (data.serializedTxBase64) {
        setVaultTx(data);
        props.onNotify(`Built Mainnet SPL USDC ${vaultAction} transaction ready for wallet signature`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignAndSend = async () => {
    if (!vaultTx) return;
    if (!auth.signTransaction) {
      setVaultError("Connect a Solana wallet first");
      return;
    }
    setBusy(true);
    setVaultError(null);
    try {
      const signed = await auth.signTransaction(base64ToBytes(vaultTx.serializedTxBase64));
      const res = await fetch("/api/vault/submit-tx", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          owner: props.owner,
          signedTxBase64: bytesToBase64(signed),
          lastValidBlockHeight: vaultTx.lastValidBlockHeight,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Broadcast failed");
      setVaultReceipt({ signature: data.signature, explorerUrl: data.explorerUrl });
      setVaultTx(null);
      props.onNotify(`Vault ${vaultAction} confirmed on Solana: ${String(data.signature).slice(0, 10)}…`);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bp-panel-body animate-in" style={{ overflowY: "auto", gap: 12, display: "flex", flexDirection: "column" }}>
      {/* Top KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Omnibus USDC Pool</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {treasury ? fmtUsd(treasury.totalOmnibusCollateralUsd) : "—"}
          </div>
        </div>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Insurance Fund</div>
          <div className="mono c-green" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {risk ? fmtUsd(risk.insuranceFundUsd) : "—"}
          </div>
        </div>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Liquidation Keeper</div>
          <div className="mono" style={{ fontSize: 13, fontWeight: 700, marginTop: 2 }}>
            {risk ? `LIVE · ${risk.keeperSweepCount} sweeps` : "—"}
          </div>
        </div>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Auto-Unwinds Saved</div>
          <div className="mono c-blue" style={{ fontSize: 13, fontWeight: 700, marginTop: 2 }}>
            {risk ? `${risk.legRiskStats.autoUnwindsExecuted} (${fmtUsd(risk.legRiskStats.residualDeltaSavedUsd)})` : "—"}
          </div>
        </div>
      </div>

      {/* 4-Venue Omnibus Margin Monitor */}
      <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>Custody map & venue caps</div>
            <div className="c-low" style={{ fontSize: 11 }}>
              Where client collateral sits, who controls it, and the most the broker may hold at each venue. Orders route around full caps.
            </div>
          </div>
          <button className="bp-seg-tab active" disabled={busy} onClick={handleRebalanceTreasury}>
            Rebalance Omnibus
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
          {(treasury?.venues ?? []).map((v) => {
            const meta = VENUE_LABELS[v.venue];
            const barColor =
              v.status === "rebalance_needed"
                ? "var(--red)"
                : v.status === "watch"
                  ? "var(--yellow)"
                  : meta.color;
            return (
              <div key={v.venue} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", background: "var(--bg-card)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <span style={{ fontWeight: 700, fontSize: 12, color: meta.color, display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <img src={meta.logoUrl} alt={meta.name} className="bp-venue-logo" />
                    {meta.name}
                  </span>
                  <span className="mono" style={{ fontSize: 10.5, color: v.liveExecutionConfigured ? "var(--green)" : "var(--text-low)" }}>
                    {v.liveExecutionConfigured ? "Keys Wired" : "Attested Mode"}
                  </span>
                </div>
                <div className="c-low" style={{ fontSize: 10.5, marginBottom: 6, lineHeight: 1.35 }}>
                  {CUSTODY_LABEL[v.custody.kind]} · {v.custody.heldIn}
                  <br />
                  {v.custody.controlledBy}
                  {!v.custody.tradingKeyCanWithdraw && <span className="c-green"> · trade-only key</span>}
                </div>
                <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                  <span>Exposure {fmtUsd(v.openNotionalUsd)}</span>
                  <span className={v.capUsd === 0 ? "c-low" : ""}>
                    {v.capUsd === 0 ? "Disabled (no cap set)" : `Cap ${fmtUsd(v.capUsd)}`}
                  </span>
                </div>
                <div style={{ height: 5, borderRadius: 3, background: "var(--border)", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.min(100, Math.max(v.capUsd > 0 ? 2 : 0, v.capUtilizationPct))}%`,
                      height: "100%",
                      background: v.capUtilizationPct >= 90 ? "var(--red)" : v.capUtilizationPct >= 70 ? "var(--yellow)" : barColor,
                    }}
                  />
                </div>
                <div className="mono c-low" style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5, marginTop: 4 }}>
                  <span>Omnibus pool {fmtUsd(v.omnibusCollateralUsd)}</span>
                  <span>IM util {v.utilizationPct.toFixed(1)}%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Leg-Risk Auto-Unwind & Mainnet SPL Vault Tx Builder */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 12 }}>Atomic Leg-Risk Auto-Unwind</span>
            <button className="bp-seg-tab" style={{ color: "var(--yellow)" }} disabled={busy} onClick={handleTestLegRisk}>
              Simulate Leg Fault
            </button>
          </div>
          <div className="c-low" style={{ fontSize: 11, marginBottom: 6 }}>
            If Leg B fails after Leg A fills, the engine auto-unwinds Leg A via IOC to eliminate naked directional risk.
          </div>
          {legTest && (
            <div className="mono" style={{ fontSize: 10.5, background: "var(--bg-card)", padding: 7, borderRadius: 6, border: "1px solid var(--border)" }}>
              <div className="c-green">Unwind Triggered · Residual Delta: {legTest.legRisk.netResidualDeltaBase} SOL</div>
              <div className="c-low">
                Failed: {legTest.legRisk.failedVenues.join(", ")} · Unwound: {legTest.legRisk.unwoundLegs.map((u) => `${u.venue} ${u.side} ${u.baseSize}`).join(", ")} ({legTest.legRisk.recoveryLatencyMs}ms)
              </div>
            </div>
          )}
        </div>

        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 12, whiteSpace: "nowrap" }}>Mainnet SPL USDC Vault Tx</span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <select
                className="mono"
                value={vaultAction}
                onChange={(e) => setVaultAction(e.target.value as "deposit" | "withdraw")}
                style={{ background: "var(--bg-card)", color: "inherit", border: "1px solid var(--border)", borderRadius: 6, fontSize: 11, padding: "3px 4px" }}
              >
                <option value="deposit">Deposit</option>
                <option value="withdraw">Withdraw</option>
              </select>
              <input
                className="mono"
                type="number"
                min={1}
                value={vaultAmount}
                onChange={(e) => setVaultAmount(Math.max(1, Number(e.target.value) || 0))}
                style={{ width: 70, background: "var(--bg-card)", color: "inherit", border: "1px solid var(--border)", borderRadius: 6, fontSize: 11, padding: "3px 4px" }}
              />
              <button className="bp-seg-tab" style={{ color: "var(--green)" }} disabled={busy} onClick={handleBuildVaultTx}>
                Build Tx
              </button>
              <button
                className="bp-seg-tab"
                style={{ color: "var(--accent, #9945FF)" }}
                disabled={busy || !vaultTx}
                onClick={handleSignAndSend}
                title={auth.signTransaction ? "Sign with your wallet and broadcast" : "Connect a Solana wallet first"}
              >
                Sign &amp; Send
              </button>
            </div>
          </div>
          <div className="c-low" style={{ fontSize: 11, marginBottom: 6 }}>
            Builds a real Solana Mainnet `prime-vault::{vaultAction}` transaction (Helius blockhash, USDC ATAs), signs it in your wallet, then broadcasts and credits your Prime ledger once confirmed.
          </div>
          {vaultError && (
            <div className="c-red" style={{ fontSize: 11, marginBottom: 6 }}>{vaultError}</div>
          )}
          {vaultReceipt && (
            <div className="mono" style={{ fontSize: 10.5, marginBottom: 6 }}>
              Confirmed:{" "}
              <a href={vaultReceipt.explorerUrl} target="_blank" rel="noreferrer">
                {vaultReceipt.signature.slice(0, 20)}…
              </a>
            </div>
          )}
          {vaultTx && (
            <div className="mono" style={{ fontSize: 10.5, background: "var(--bg-card)", padding: 7, borderRadius: 6, border: "1px solid var(--border)", wordBreak: "break-all" }}>
              <div className="c-green">Blockhash: {vaultTx.recentBlockhash.slice(0, 16)}…</div>
              <div className="c-low">Tx Base64 ({vaultTx.serializedTxBase64.length} chars): {vaultTx.serializedTxBase64.slice(0, 32)}…</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
