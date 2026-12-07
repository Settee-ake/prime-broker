import { useState } from "react";
import type { CandlePoint, MarketSymbol } from "./types";

interface Props {
  symbol: MarketSymbol;
  candles: CandlePoint[];
  interval: "1m" | "5m" | "15m" | "1h";
  onIntervalChange: (iv: "1m" | "5m" | "15m" | "1h") => void;
  liveMid?: number;
}

const INTERVALS: Array<"1m" | "5m" | "15m" | "1h"> = ["1m", "5m", "15m", "1h"];

function fmtPx(p: number) {
  if (!Number.isFinite(p) || p === 0) return "—";
  if (p >= 1000) return p.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (p >= 10) return p.toFixed(2);
  return p.toFixed(4);
}

export function PriceChart({
  symbol,
  candles,
  interval,
  onIntervalChange,
  liveMid,
}: Props) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [mode, setMode] = useState<"candles" | "area">("candles");

  const width = 680;
  const height = 290;
  const padTop = 14;
  const padRight = 64;
  const padBottom = 46; // space for volume bars + axis
  const padLeft = 8;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const latest = candles[candles.length - 1];
  const first = candles[0];
  const active = hoverIdx !== null && candles[hoverIdx] ? candles[hoverIdx] : latest;

  const lastClose = liveMid && liveMid > 0 ? liveMid : latest?.close ?? 0;
  const pctChange =
    first && first.open > 0
      ? ((lastClose - first.open) / first.open) * 100
      : 0;
  const isUp = pctChange >= 0;

  let minP = Infinity;
  let maxP = -Infinity;
  let maxVol = 0;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
    if (c.volume > maxVol) maxVol = c.volume;
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
    minP = 0;
    maxP = 1;
  }
  const range = Math.max(maxP - minP, maxP * 0.002, 1e-6);
  minP -= range * 0.06;
  maxP += range * 0.06;
  const fullRange = maxP - minP;

  const xAt = (i: number) =>
    padLeft + ((i + 0.5) / Math.max(1, candles.length)) * chartW;
  const yAt = (price: number) =>
    padTop + ((maxP - price) / fullRange) * chartH;

  const candleW = Math.max(3, Math.min(10, (chartW / Math.max(1, candles.length)) * 0.64));

  const linePoints = candles
    .map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.close).toFixed(1)}`)
    .join(" ");
  const areaPoints =
    candles.length > 0
      ? `${xAt(0).toFixed(1)},${(padTop + chartH).toFixed(1)} ${linePoints} ${xAt(
          candles.length - 1
        ).toFixed(1)},${(padTop + chartH).toFixed(1)}`
      : "";

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    y: padTop + t * chartH,
    price: maxP - t * fullRange,
  }));

  const currentY = Math.max(padTop, Math.min(padTop + chartH, yAt(lastClose)));

  return (
    <div className="bp-chart-wrap">
      <div className="bp-chart-meta">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
            {symbol}-PERP · {interval} · Unified
          </span>
          {active && (
            <span className="mono c-muted" style={{ fontSize: 11 }}>
              O <strong style={{ color: "var(--text-high)" }}>{fmtPx(active.open)}</strong>{" "}
              H <strong style={{ color: "var(--text-high)" }}>{fmtPx(active.high)}</strong>{" "}
              L <strong style={{ color: "var(--text-high)" }}>{fmtPx(active.low)}</strong>{" "}
              C{" "}
              <strong className={active.close >= active.open ? "c-green" : "c-red"}>
                {fmtPx(active.close)}
              </strong>
            </span>
          )}
          <span className={`mono ${isUp ? "c-green" : "c-red"}`} style={{ fontSize: 11, fontWeight: 600 }}>
            {isUp ? "+" : ""}
            {pctChange.toFixed(2)}%
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div className="bp-tf-pills">
            <button
              className={`bp-tf-btn ${mode === "candles" ? "active" : ""}`}
              onClick={() => setMode("candles")}
            >
              Candles
            </button>
            <button
              className={`bp-tf-btn ${mode === "area" ? "active" : ""}`}
              onClick={() => setMode("area")}
            >
              Area
            </button>
          </div>
          <div className="bp-tf-pills">
            {INTERVALS.map((iv) => (
              <button
                key={iv}
                className={`bp-tf-btn ${interval === iv ? "active" : ""}`}
                onClick={() => onIntervalChange(iv)}
              >
                {iv}
              </button>
            ))}
          </div>
        </div>
      </div>

      {candles.length === 0 ? (
        <div
          className="c-low"
          style={{
            flex: 1,
            minHeight: 280,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          Streaming live {symbol} candles...
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: "100%", flex: 1, minHeight: 280, display: "block" }}
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const idx = Math.round(((relX - padLeft) / chartW) * (candles.length - 1));
            setHoverIdx(Math.max(0, Math.min(candles.length - 1, idx)));
          }}
        >
          <defs>
            <linearGradient id="bpAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={isUp ? "#00c278" : "#fd4b4e"} stopOpacity="0.28" />
              <stop offset="100%" stopColor={isUp ? "#00c278" : "#fd4b4e"} stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Subtle Watermark (Backpack signature) */}
          <text
            x={padLeft + chartW / 2}
            y={padTop + chartH / 2 + 8}
            textAnchor="middle"
            fill="var(--text-high)"
            opacity="0.04"
            fontSize="32"
            fontWeight="800"
            letterSpacing="0.04em"
          >
            PRIME BROKER
          </text>

          {/* Horizontal Grid + Right Price Scale */}
          {gridTicks.map((g, i) => (
            <g key={i}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={g.y}
                y2={g.y}
                stroke="var(--border-subtle)"
                strokeDasharray="2 3"
              />
              <text
                x={width - padRight + 6}
                y={g.y + 3}
                fill="var(--text-low)"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                {fmtPx(g.price)}
              </text>
            </g>
          ))}

          {/* Volume Histogram at bottom */}
          {maxVol > 0 &&
            candles.map((c, i) => {
              const vh = (c.volume / maxVol) * 32;
              const up = c.close >= c.open;
              return (
                <rect
                  key={`v-${c.time}`}
                  x={xAt(i) - candleW / 2}
                  y={height - 6 - vh}
                  width={candleW}
                  height={Math.max(1, vh)}
                  fill={up ? "rgba(0, 194, 120, 0.25)" : "rgba(253, 75, 78, 0.25)"}
                  rx="1"
                />
              );
            })}

          {/* Candlesticks or Area */}
          {mode === "candles" ? (
            candles.map((c, i) => {
              const cx = xAt(i);
              const up = c.close >= c.open;
              const color = up ? "var(--green)" : "var(--red)";
              const bodyTop = yAt(Math.max(c.open, c.close));
              const bodyBot = yAt(Math.min(c.open, c.close));
              const bodyH = Math.max(1.5, bodyBot - bodyTop);
              return (
                <g key={c.time}>
                  <line
                    x1={cx}
                    x2={cx}
                    y1={yAt(c.high)}
                    y2={yAt(c.low)}
                    stroke={color}
                    strokeWidth="1.2"
                  />
                  <rect
                    x={cx - candleW / 2}
                    y={bodyTop}
                    width={candleW}
                    height={bodyH}
                    fill={color}
                    rx="1"
                  />
                </g>
              );
            })
          ) : (
            <>
              <polygon points={areaPoints} fill="url(#bpAreaGrad)" />
              <polyline
                fill="none"
                stroke={isUp ? "var(--green)" : "var(--red)"}
                strokeWidth="2"
                strokeLinejoin="round"
                points={linePoints}
              />
            </>
          )}

          {/* Live Price Dashed Line + Right Axis Pill */}
          <line
            x1={padLeft}
            x2={width - padRight}
            y1={currentY}
            y2={currentY}
            stroke={isUp ? "var(--green)" : "var(--red)"}
            strokeDasharray="3 3"
            strokeWidth="1"
            opacity="0.7"
          />
          <rect
            x={width - padRight + 2}
            y={currentY - 9}
            width={padRight - 4}
            height={18}
            rx="4"
            fill={isUp ? "var(--green)" : "var(--red)"}
          />
          <text
            x={width - padRight + 6}
            y={currentY + 3.5}
            fill="#ffffff"
            fontSize="10"
            fontWeight="700"
            fontFamily="JetBrains Mono, monospace"
          >
            {fmtPx(lastClose)}
          </text>

          {/* Hover Crosshair */}
          {hoverIdx !== null && candles[hoverIdx] && (
            <g>
              <line
                x1={xAt(hoverIdx)}
                x2={xAt(hoverIdx)}
                y1={padTop}
                y2={height - 6}
                stroke="var(--text-low)"
                strokeDasharray="3 3"
              />
              <circle
                cx={xAt(hoverIdx)}
                cy={yAt(candles[hoverIdx].close)}
                r="3.5"
                fill="var(--text-high)"
                stroke="var(--bg-l1)"
                strokeWidth="1.5"
              />
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
