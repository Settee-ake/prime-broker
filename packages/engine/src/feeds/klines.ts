/**
 * Composite candles: the chart shows one price series built from every venue
 * that publishes public candles (Pacifica + Backpack today). Each bucket is the
 * volume-weighted blend of the venue candles that traded in it, so a thin venue
 * cannot paint a fake wick. Buckets where nobody traded are carried forward as
 * flat candles so the series has no holes.
 */
import type { MarketSymbol } from "../types.js";

const PACIFICA_API_BASE =
  process.env.PACIFICA_API_BASE ?? "https://api.pacifica.fi/api/v1";
const BACKPACK_API_BASE =
  process.env.BACKPACK_API_BASE ?? "https://api.backpack.exchange";

export type KlineInterval = "1m" | "5m" | "15m" | "1h";

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type KlineSource = "pacifica" | "backpack";

export interface CompositeKlines {
  candles: CandlePoint[];
  sources: KlineSource[];
}

export const INTERVAL_MS: Record<KlineInterval, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
};

const klineCache = new Map<string, { ts: number; data: CompositeKlines }>();
const KLINE_TTL_MS = 10_000;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

function clean(rows: CandlePoint[]): CandlePoint[] {
  return rows
    .filter(
      (c) =>
        Number.isFinite(c.time) &&
        [c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0)
    )
    .sort((a, b) => a.time - b.time);
}

async function fetchPacifica(
  symbol: string,
  interval: KlineInterval,
  start: number,
  end: number
): Promise<CandlePoint[]> {
  const json = await getJson<{
    data?: Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>;
  }>(
    `${PACIFICA_API_BASE}/kline?symbol=${encodeURIComponent(symbol)}&interval=${interval}&start_time=${start}&end_time=${end}`
  );
  return clean(
    (json.data ?? []).map((d) => ({
      time: Number(d.t),
      open: Number(d.o),
      high: Number(d.h),
      low: Number(d.l),
      close: Number(d.c),
      volume: Number(d.v) || 0,
    }))
  );
}

/** Backpack returns UTC "YYYY-MM-DD HH:MM:SS" bucket starts and wants seconds. */
export function parseBackpackTime(s: string): number {
  return Date.parse(`${s.replace(" ", "T")}Z`);
}

async function fetchBackpack(
  symbol: string,
  interval: KlineInterval,
  start: number,
  end: number
): Promise<CandlePoint[]> {
  const rows = await getJson<
    Array<{ start: string; open: string; high: string; low: string; close: string; volume: string }>
  >(
    `${BACKPACK_API_BASE}/api/v1/klines?symbol=${encodeURIComponent(
      `${symbol}_USDC_PERP`
    )}&interval=${interval}&startTime=${Math.floor(start / 1000)}&endTime=${Math.ceil(end / 1000)}`
  );
  return clean(
    (Array.isArray(rows) ? rows : []).map((d) => ({
      time: parseBackpackTime(d.start),
      open: Number(d.open),
      high: Number(d.high),
      low: Number(d.low),
      close: Number(d.close),
      volume: Number(d.volume) || 0,
    }))
  );
}

/**
 * Blend per-venue candle series into one. Weights are traded volume; a bucket
 * with zero volume everywhere uses equal weights.
 */
export function compositeCandles(
  series: CandlePoint[][],
  intervalMs: number,
  limit: number
): CandlePoint[] {
  const buckets = new Map<number, CandlePoint[]>();
  for (const rows of series) {
    for (const c of rows) {
      const t = Math.floor(c.time / intervalMs) * intervalMs;
      const list = buckets.get(t) ?? [];
      list.push(c);
      buckets.set(t, list);
    }
  }
  const times = [...buckets.keys()].sort((a, b) => a - b);
  if (times.length === 0) return [];

  const blended = new Map<number, CandlePoint>();
  for (const t of times) {
    const list = buckets.get(t)!;
    const totalVol = list.reduce((s, c) => s + c.volume, 0);
    const w = (c: CandlePoint) => (totalVol > 0 ? c.volume / totalVol : 1 / list.length);
    const avg = (pick: (c: CandlePoint) => number) =>
      list.reduce((s, c) => s + pick(c) * w(c), 0);
    const open = avg((c) => c.open);
    const close = avg((c) => c.close);
    blended.set(t, {
      time: t,
      open,
      close,
      high: Math.max(avg((c) => c.high), open, close),
      low: Math.min(avg((c) => c.low), open, close),
      volume: totalVol,
    });
  }

  // Fill gaps with flat candles at the previous close.
  const out: CandlePoint[] = [];
  const first = times[0];
  const last = times[times.length - 1];
  let prevClose = blended.get(first)!.open;
  for (let t = first; t <= last; t += intervalMs) {
    const c = blended.get(t);
    if (c) {
      out.push(c);
      prevClose = c.close;
    } else {
      out.push({ time: t, open: prevClose, high: prevClose, low: prevClose, close: prevClose, volume: 0 });
    }
  }
  return out.slice(-limit);
}

export async function fetchCompositeKlines(
  symbol: MarketSymbol | string,
  interval: KlineInterval = "5m",
  limit = 120
): Promise<CompositeKlines> {
  const sym = symbol.toUpperCase();
  const key = `${sym}:${interval}:${limit}`;
  const now = Date.now();
  const cached = klineCache.get(key);
  if (cached && now - cached.ts < KLINE_TTL_MS) return cached.data;

  const start = now - INTERVAL_MS[interval] * limit;
  const sources: KlineSource[] = ["pacifica", "backpack"];
  const results = await Promise.allSettled([
    fetchPacifica(sym, interval, start, now),
    fetchBackpack(sym, interval, start, now),
  ]);
  const series: CandlePoint[][] = [];
  const used: KlineSource[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value.length > 0) {
      series.push(r.value);
      used.push(sources[i]);
    }
  });
  if (series.length === 0) return cached?.data ?? { candles: [], sources: [] };

  const data = { candles: compositeCandles(series, INTERVAL_MS[interval], limit), sources: used };
  klineCache.set(key, { ts: now, data });
  return data;
}
