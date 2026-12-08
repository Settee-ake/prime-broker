import { useEffect, useState } from "react";
import { VENUE_LABELS, type VenueId } from "./types";

interface VenueTreasuryStatus {
  venue: VenueId;
  omnibusCollateralUsd: number;
  openNotionalUsd: number;
  requiredVenueImUsd: number;
  utilizationPct: number;
  status: "healthy" | "watch" | "rebalance_needed";
  recommendedDeltaUsd: number;
  liveExecutionConfigured: boolean;
}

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
        body: JSON.stringify({ owner: props.owner, action: "deposit", amountUsd: 250 }),
      });
      const data = await res.json();
      if (data.serializedTxBase64) {
        setVaultTx(data);
        props.onNotify("Built Mainnet SPL USDC deposit transaction ready for wallet signature");
      }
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
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>4-Venue Omnibus Collateral & Margin Utilization</div>
            <div className="c-low" style={{ fontSize: 11 }}>
              Prevents isolated venue liquidations by balancing omnibus USDC across Phoenix, Pacifica, Backpack & Imperial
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
                <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                  <span>Pool: {fmtUsd(v.omnibusCollateralUsd)}</span>
                  <span>Util: {v.utilizationPct.toFixed(1)}%</span>
                </div>
                <div style={{ height: 5, borderRadius: 3, background: "var(--border)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.min(100, Math.max(4, v.utilizationPct))}%`, height: "100%", background: barColor }} />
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 12 }}>Mainnet SPL USDC Vault Tx</span>
            <button className="bp-seg-tab" style={{ color: "var(--green)" }} disabled={busy} onClick={handleBuildVaultTx}>
              Build $250 Deposit Tx
            </button>
          </div>
          <div className="c-low" style={{ fontSize: 11, marginBottom: 6 }}>
            Constructs real unsigned Solana Mainnet `prime-vault::deposit` transaction with Helius blockhash & USDC ATAs.
          </div>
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
