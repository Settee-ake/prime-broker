import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { VENUE_LABELS, type CandlePoint, type MarketSymbol, type VenueId } from "./types";

type Interval = "1m" | "5m" | "15m" | "1h";

interface Props {
  symbol: MarketSymbol;
  candles: CandlePoint[];
  sources?: VenueId[];
  interval: Interval;
  onIntervalChange: (iv: Interval) => void;
  liveMid?: number;
  theme: "dark" | "light";
}

const INTERVALS: Interval[] = ["1m", "5m", "15m", "1h"];
const INTERVAL_MS: Record<Interval, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };

function fmtPx(p: number | undefined) {
  if (!p || !Number.isFinite(p)) return "—";
  if (p >= 1000) return p.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (p >= 10) return p.toFixed(2);
  return p.toFixed(4);
}

function cssVar(name: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

const toSec = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;

export function PriceChart({ symbol, candles, sources, interval, onIntervalChange, liveMid, theme }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const areaRef = useRef<ISeriesApi<"Area"> | null>(null);
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const lastRef = useRef<CandlePoint | null>(null);
  const fittedKey = useRef<string>("");
  const [mode, setMode] = useState<"candles" | "area">("candles");
  const [hover, setHover] = useState<CandlePoint | null>(null);
  const [lastBar, setLastBar] = useState<CandlePoint | null>(null);

  // Create the chart once.
  useEffect(() => {
    if (!hostRef.current) return;
    const chart = createChart(hostRef.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, fontFamily: "Inter, system-ui, sans-serif", fontSize: 11 },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 7 },
    });
    const candle = chart.addSeries(CandlestickSeries, { borderVisible: false, priceLineStyle: LineStyle.Dashed });
    const area = chart.addSeries(AreaSeries, { lineWidth: 2, visible: false, priceLineStyle: LineStyle.Dashed });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.subscribeCrosshairMove((p) => {
      const d = p.seriesData.get(candle) as { open?: number; high?: number; low?: number; close?: number } | undefined;
      if (!p.time || !d || d.close === undefined) return setHover(null);
      setHover({ time: Number(p.time) * 1000, open: d.open!, high: d.high!, low: d.low!, close: d.close, volume: 0 });
    });
    chartRef.current = chart;
    candleRef.current = candle;
    areaRef.current = area;
    volRef.current = vol;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, []);

  // Theme colours come from the app's CSS variables.
  useEffect(() => {
    // The parent sets data-theme in its own effect, which runs after ours.
    const raf = requestAnimationFrame(() => paintTheme());
    return () => cancelAnimationFrame(raf);
  }, [theme]);

  function paintTheme() {
    const chart = chartRef.current;
    if (!chart) return;
    const up = cssVar("--green", "#00c278");
    const down = cssVar("--red", "#fd4b4e");
    const text = cssVar("--text-low", "#8a8f98");
    const grid = cssVar("--border-subtle", "rgba(255,255,255,0.06)");
    chart.applyOptions({
      layout: { textColor: text },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    });
    candleRef.current?.applyOptions({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down });
    areaRef.current?.applyOptions({ lineColor: up, topColor: `${up}55`, bottomColor: `${up}00` });
  }

  useEffect(() => {
    candleRef.current?.applyOptions({ visible: mode === "candles" });
    areaRef.current?.applyOptions({ visible: mode === "area" });
  }, [mode]);

  // Full history whenever candles reload.
  useEffect(() => {
    if (!candleRef.current || candles.length === 0) return;
    const up = cssVar("--green", "#00c278");
    const down = cssVar("--red", "#fd4b4e");
    candleRef.current.setData(candles.map((c) => ({ time: toSec(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
    areaRef.current?.setData(candles.map((c) => ({ time: toSec(c.time), value: c.close })));
    volRef.current?.setData(
      candles.map((c) => ({ time: toSec(c.time), value: c.volume, color: `${c.close >= c.open ? up : down}40` }))
    );
    lastRef.current = { ...candles[candles.length - 1] };
    setLastBar(lastRef.current);
    const key = `${symbol}:${interval}`;
    if (fittedKey.current !== key) {
      chartRef.current?.timeScale().fitContent();
      fittedKey.current = key;
    }
  }, [candles, symbol, interval]);

  // Live tick: extend the last bar with the consolidated mid, or open a new one.
  useEffect(() => {
    const last = lastRef.current;
    if (!liveMid || !(liveMid > 0) || !last || !candleRef.current) return;
    const step = INTERVAL_MS[interval];
    const bucket = Math.floor(Date.now() / step) * step;
    const bar: CandlePoint =
      bucket > last.time
        ? { time: bucket, open: last.close, high: Math.max(last.close, liveMid), low: Math.min(last.close, liveMid), close: liveMid, volume: 0 }
        : { ...last, high: Math.max(last.high, liveMid), low: Math.min(last.low, liveMid), close: liveMid };
    candleRef.current.update({ time: toSec(bar.time), open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    areaRef.current?.update({ time: toSec(bar.time), value: bar.close });
    lastRef.current = bar;
    setLastBar(bar);
  }, [liveMid, interval]);

  const shown = hover ?? lastBar;
  const first = candles[0];
  const pct = first && lastBar ? ((lastBar.close - first.open) / first.open) * 100 : 0;
  const sourceNames = (sources ?? []).map((v) => VENUE_LABELS[v]?.name ?? v);

  return (
    <div className="bp-chart-wrap">
      <div className="bp-chart-meta">
        <div className="bp-chart-legend mono">
          <span className="bp-chart-sym">
            {symbol} · {interval}
          </span>
          {shown && (
            <span className="c-muted">
              O <b>{fmtPx(shown.open)}</b> H <b>{fmtPx(shown.high)}</b> L <b>{fmtPx(shown.low)}</b> C{" "}
              <b className={shown.close >= shown.open ? "c-green" : "c-red"}>{fmtPx(shown.close)}</b>
            </span>
          )}
          <span className={pct >= 0 ? "c-green" : "c-red"}>
            {pct >= 0 ? "+" : ""}
            {pct.toFixed(2)}%
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div className="bp-tf-pills">
            {INTERVALS.map((iv) => (
              <button key={iv} className={`bp-tf-btn ${interval === iv ? "active" : ""}`} onClick={() => onIntervalChange(iv)}>
                {iv}
              </button>
            ))}
          </div>
          <div className="bp-tf-pills">
            <button className={`bp-tf-btn ${mode === "candles" ? "active" : ""}`} onClick={() => setMode("candles")} title="Candles">
              Candles
            </button>
            <button className={`bp-tf-btn ${mode === "area" ? "active" : ""}`} onClick={() => setMode("area")} title="Line">
              Line
            </button>
          </div>
        </div>
      </div>
      <div className="bp-chart-stage">
        <div className="bp-chart-host" ref={hostRef} />
        {candles.length === 0 && <div className="bp-chart-empty c-low">Loading {symbol} candles…</div>}
      </div>
      {sourceNames.length > 0 && (
        <div className="bp-chart-source c-low">
          Composite price, volume-weighted from {sourceNames.join(" + ")}. Live bar follows the consolidated mid.
        </div>
      )}
    </div>
  );
}
