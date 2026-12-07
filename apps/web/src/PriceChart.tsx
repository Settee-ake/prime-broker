import { useMemo, useState } from "react";
import type { CandlePoint } from "./types";

interface PriceChartProps {
  symbol: string;
  candles: CandlePoint[];
  interval: "1m" | "5m" | "15m" | "1h";
  onIntervalChange: (iv: "1m" | "5m" | "15m" | "1h") => void;
  liveMid?: number;
}

const INTERVALS: Array<"1m" | "5m" | "15m" | "1h"> = ["1m", "5m", "15m", "1h"];

export default function PriceChart({
  symbol,
  candles,
  interval,
  onIntervalChange,
  liveMid,
}: PriceChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const stats = useMemo(() => {
    if (candles.length < 2) return null;
    const first = candles[0].open;
    const last = liveMid && liveMid > 0 ? liveMid : candles[candles.length - 1].close;
    const changePct = first > 0 ? ((last - first) / first) * 100 : 0;
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const maxP = Math.max(...highs, last);
    const minP = Math.min(...lows, last);
    const pad = Math.max((maxP - minP) * 0.08, maxP * 0.0005);
    return {
      first,
      last,
      changePct,
      maxP: maxP + pad,
      minP: minP - pad,
      high24: Math.max(...highs),
      low24: Math.min(...lows),
      isUp: changePct >= 0,
    };
  }, [candles, liveMid]);

  const W = 620;
  const H = 165;

  const points = useMemo(() => {
    if (!stats || candles.length === 0) return "";
    const range = Math.max(1e-9, stats.maxP - stats.minP);
    return candles
      .map((c, i) => {
        const x = (i / Math.max(1, candles.length - 1)) * W;
        const y = H - ((c.close - stats.minP) / range) * H;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [candles, stats]);

  const areaPath = useMemo(() => {
    if (!points) return "";
    return `M 0,${H} L ${points.replace(/ /g, " L ")} L ${W},${H} Z`;
  }, [points]);

  const hovered = hoverIdx !== null ? candles[hoverIdx] : null;
  const strokeColor = stats?.isUp ? "#22c55e" : "#ef4444";

  return (
    <div className="chart-card">
      <div className="chart-header">
        <div className="chart-title-row mono">
          <strong>{symbol}-PERP</strong>
          {stats && (
            <>
              <span style={{ fontSize: 15, fontWeight: 700 }}>
                ${(hovered ? hovered.close : stats.last).toLocaleString("en-US", {
                  minimumFractionDigits: stats.last < 10 ? 4 : 2,
                  maximumFractionDigits: stats.last < 10 ? 4 : 2,
                })}
              </span>
              <span className={stats.isUp ? "text-green" : "text-red"}>
                {stats.isUp ? "+" : ""}
                {stats.changePct.toFixed(2)}%
              </span>
              {hovered ? (
                <span className="text-muted" style={{ fontSize: 11 }}>
                  {new Date(hovered.time).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  · H:{hovered.high.toFixed(2)} L:{hovered.low.toFixed(2)}
                </span>
              ) : (
                <span className="text-muted" style={{ fontSize: 11 }}>
                  H:${stats.high24.toFixed(stats.last < 10 ? 4 : 2)} · L:$
                  {stats.low24.toFixed(stats.last < 10 ? 4 : 2)}
                </span>
              )}
            </>
          )}
        </div>
        <div className="filter-pills">
          {INTERVALS.map((iv) => (
            <button
              key={iv}
              className={`pill-btn ${interval === iv ? "active" : ""}`}
              onClick={() => onIntervalChange(iv)}
            >
              {iv}
            </button>
          ))}
        </div>
      </div>

      {stats && candles.length > 1 ? (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="price-chart-svg"
          preserveAspectRatio="none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setHoverIdx(Math.round(rel * (candles.length - 1)));
          }}
        >
          <defs>
            <linearGradient id="primeChartGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <path d={areaPath} fill="url(#primeChartGrad)" />
          <polyline
            fill="none"
            stroke={strokeColor}
            strokeWidth="2"
            points={points}
          />
          {hoverIdx !== null && (
            <line
              x1={(hoverIdx / Math.max(1, candles.length - 1)) * W}
              y1={0}
              x2={(hoverIdx / Math.max(1, candles.length - 1)) * W}
              y2={H}
              stroke="#64748b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          )}
        </svg>
      ) : (
        <div className="chart-empty mono text-muted">
          Loading live {symbol} market candles...
        </div>
      )}
    </div>
  );
}
