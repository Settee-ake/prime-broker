import { useEffect, useState } from "react";

export type CollateralAsset = "USDC" | "JitoSOL" | "SOL" | "BTC" | "ETH";

export interface CollateralPositionView {
  asset: CollateralAsset;
  name: string;
  amount: number;
  markPriceUsd: number;
  marketValueUsd: number;
  ltvPct: number;
  haircutPct: number;
  marginWeightUsd: number;
  nativeYieldAprPct: number;
  annualYieldUsd: number;
  accent: string;
  mintLabel: string;
}

export interface PrimeCreditSummary {
  assets: CollateralPositionView[];
  totalCollateralMarketUsd: number;
  weightedCollateralUsd: number;
  borrowedUsdc: number;
  netCollateralUsd: number;
  maxBorrowableUsdc: number;
  availableCreditUsd: number;
  creditUtilizationPct: number;
  borrowAprPct: number;
  blendedCollateralYieldAprPct: number;
  netCarryAprPct: number;
  annualCollateralYieldUsd: number;
  annualBorrowCostUsd: number;
  poolTotalLiquidityUsd: number;
}

const fmtUsd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const QUICK_DEPOSIT: Record<CollateralAsset, number> = {
  USDC: 1000,
  JitoSOL: 10,
  SOL: 10,
  BTC: 0.05,
  ETH: 1,
};

export function PrimeCreditPanel(props: {
  owner?: string;
  onAccountUpdated: (account: unknown) => void;
  onNotify: (msg: string) => void;
}) {
  const [credit, setCredit] = useState<PrimeCreditSummary | null>(null);
  const [borrowInput, setBorrowInput] = useState("2000");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const q = props.owner ? `?owner=${encodeURIComponent(props.owner)}` : "";
      const res = await fetch(`/api/prime/credit${q}`);
      if (res.ok) {
        const data = await res.json();
        setCredit(data.credit);
      }
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [props.owner]);

  const mutateCollateral = async (
    asset: CollateralAsset,
    action: "deposit" | "withdraw",
    amount: number
  ) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/prime/collateral", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: props.owner, asset, action, amount }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error ?? "Collateral update failed");
        return;
      }
      setCredit(data.credit);
      if (data.account) props.onAccountUpdated(data.account);
      props.onNotify(
        `${action === "deposit" ? "Deposited" : "Withdrew"} ${amount} ${asset} ${
          action === "deposit" ? "into" : "from"
        } Unified Prime Vault`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleBorrowOrRepay = async (action: "borrow" | "repay", amountUsd: number) => {
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/prime/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: props.owner, amountUsd }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error ?? `Failed to ${action} USDC`);
        return;
      }
      setCredit(data.credit);
      if (data.account) props.onAccountUpdated(data.account);
      props.onNotify(
        action === "borrow"
          ? `Borrowed ${fmtUsd(data.borrowedAmountUsd)} USDC from Prime Credit into cross-venue margin`
          : `Repaid ${fmtUsd(data.repaidAmountUsd)} USDC Prime Credit debt`
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="bp-panel-body animate-in"
      style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}
    >
      {err && (
        <div
          style={{
            background: "rgba(234, 56, 59, 0.14)",
            border: "1px solid rgba(234, 56, 59, 0.4)",
            borderRadius: 8,
            padding: "8px 10px",
            fontSize: 12,
            color: "var(--red)",
          }}
        >
          {err}
        </div>
      )}

      {/* Prime Credit KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Weighted Prime Margin</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {credit ? fmtUsd(credit.weightedCollateralUsd) : "—"}
          </div>
          <div className="c-low mono" style={{ fontSize: 10 }}>
            Market: {credit ? fmtUsd(credit.totalCollateralMarketUsd) : "—"}
          </div>
        </div>

        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Available Prime Credit</div>
          <div className="mono c-green" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {credit ? fmtUsd(credit.availableCreditUsd) : "—"}
          </div>
          <div className="c-low mono" style={{ fontSize: 10 }}>
            Borrowed: {credit ? fmtUsd(credit.borrowedUsdc) : "$0.00"}
          </div>
        </div>

        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Collateral Yield vs Borrow</div>
          <div className="mono c-green" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {credit ? `+${credit.blendedCollateralYieldAprPct.toFixed(2)}%` : "—"}
          </div>
          <div className="c-low mono" style={{ fontSize: 10 }}>
            Borrow APR: {credit ? `${credit.borrowAprPct.toFixed(2)}%` : "—"}
          </div>
        </div>

        <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Net Portfolio Carry</div>
          <div
            className={`mono ${(credit?.netCarryAprPct ?? 0) >= 0 ? "c-green" : "c-yellow"}`}
            style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}
          >
            {credit ? `${credit.netCarryAprPct >= 0 ? "+" : ""}${credit.netCarryAprPct.toFixed(2)}% APR` : "—"}
          </div>
          <div className="c-low mono" style={{ fontSize: 10 }}>
            +{credit ? fmtUsd(credit.annualCollateralYieldUsd) : "$0"}/yr yield
          </div>
        </div>
      </div>

      {/* Multi-Collateral Portfolio Table */}
      <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>Multi-Collateral Prime Vault (LTV-Weighted Margin)</div>
            <div className="c-low" style={{ fontSize: 11 }}>
              Post yield-bearing JitoSOL, SOL, BTC, ETH, or USDC once — backs all 4 perp venues simultaneously
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {(credit?.assets ?? []).map((a) => (
            <div
              key={a.asset}
              style={{
                display: "grid",
                gridTemplateColumns: "1.4fr 1fr 0.9fr 1fr 1.1fr",
                alignItems: "center",
                gap: 8,
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-card)",
                fontSize: 11.5,
              }}
            >
              <div>
                <div style={{ fontWeight: 700, color: a.accent }}>
                  {a.asset}{" "}
                  {a.nativeYieldAprPct > 0 && (
                    <span className="c-green mono" style={{ fontSize: 10, fontWeight: 600 }}>
                      +{a.nativeYieldAprPct}% APY
                    </span>
                  )}
                </div>
                <div className="c-low" style={{ fontSize: 10 }}>
                  {a.name} · {a.ltvPct}% LTV
                </div>
              </div>

              <div className="mono">
                <div>{a.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })}</div>
                <div className="c-low" style={{ fontSize: 10 }}>{fmtUsd(a.markPriceUsd)}</div>
              </div>

              <div className="mono">
                <div>{fmtUsd(a.marketValueUsd)}</div>
                <div className="c-low" style={{ fontSize: 10 }}>Market</div>
              </div>

              <div className="mono">
                <div className="c-green">{fmtUsd(a.marginWeightUsd)}</div>
                <div className="c-low" style={{ fontSize: 10 }}>Margin Power</div>
              </div>

              <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                <button
                  className="bp-seg-tab active"
                  style={{ padding: "3px 8px", fontSize: 10.5 }}
                  disabled={busy}
                  onClick={() => mutateCollateral(a.asset, "deposit", QUICK_DEPOSIT[a.asset])}
                >
                  +{QUICK_DEPOSIT[a.asset]}
                </button>
                <button
                  className="bp-seg-tab"
                  style={{ padding: "3px 8px", fontSize: 10.5 }}
                  disabled={busy || a.amount < QUICK_DEPOSIT[a.asset]}
                  onClick={() => mutateCollateral(a.asset, "withdraw", QUICK_DEPOSIT[a.asset])}
                >
                  -{QUICK_DEPOSIT[a.asset]}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Prime Credit Line Borrow / Repay */}
      <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>Prime USDC Credit Line & Financing</div>
            <div className="c-low" style={{ fontSize: 11 }}>
              Borrow USDC against your JitoSOL/SOL/BTC collateral to fund cross-venue perp margin without selling spot
            </div>
          </div>
          <span className="mono" style={{ fontSize: 11, color: "var(--blue)" }}>
            Credit Util: {credit ? `${credit.creditUtilizationPct.toFixed(1)}%` : "0%"}
          </span>
        </div>

        <div style={{ height: 6, borderRadius: 3, background: "var(--border)", overflow: "hidden", marginBottom: 10 }}>
          <div
            style={{
              width: `${Math.min(100, credit?.creditUtilizationPct ?? 0)}%`,
              height: "100%",
              background:
                (credit?.creditUtilizationPct ?? 0) > 80
                  ? "var(--red)"
                  : (credit?.creditUtilizationPct ?? 0) > 55
                    ? "var(--yellow)"
                    : "var(--green)",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="number"
            value={borrowInput}
            onChange={(e) => setBorrowInput(e.target.value)}
            placeholder="USDC amount"
            style={{
              width: 130,
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-card)",
              color: "var(--text-high)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
          />
          <button
            className="bp-seg-tab active"
            style={{ color: "var(--green)" }}
            disabled={busy}
            onClick={() => handleBorrowOrRepay("borrow", Number(borrowInput))}
          >
            Borrow USDC to Margin
          </button>
          <button
            className="bp-seg-tab"
            disabled={busy || (credit?.borrowedUsdc ?? 0) <= 0}
            onClick={() => handleBorrowOrRepay("repay", Number(borrowInput))}
          >
            Repay Debt
          </button>
          <button
            className="bp-seg-tab"
            disabled={busy || (credit?.borrowedUsdc ?? 0) <= 0}
            onClick={() => handleBorrowOrRepay("repay", credit?.borrowedUsdc ?? 0)}
          >
            Repay Max
          </button>
        </div>
      </div>
    </div>
  );
}
