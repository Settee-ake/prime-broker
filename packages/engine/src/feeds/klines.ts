const PACIFICA_API_BASE =
  process.env.PACIFICA_API_BASE ?? "https://api.pacifica.fi/api/v1";

export type KlineInterval = "1m" | "5m" | "15m" | "1h";

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const INTERVAL_MS: Record<KlineInterval, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
};

const klineCache = new Map<string, { ts: number; data: CandlePoint[] }>();
const KLINE_TTL_MS = 12_000;

export async function fetchMarketKlines(
  symbol: string,
  interval: KlineInterval = "5m",
  limit = 60
): Promise<CandlePoint[]> {
  const key = `${symbol.toUpperCase()}:${interval}`;
  const now = Date.now();
  const cached = klineCache.get(key);
  if (cached && now - cached.ts < KLINE_TTL_MS) {
    return cached.data;
  }

  const end = now;
  const start = end - INTERVAL_MS[interval] * limit;
  const url = `${PACIFICA_API_BASE}/kline?symbol=${encodeURIComponent(
    symbol.toUpperCase()
  )}&interval=${interval}&start_time=${start}&end_time=${end}`;

  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return cached?.data ?? [];
    const json = (await res.json()) as {
      data?: Array<{
        t: number;
        o: string;
        h: string;
        l: string;
        c: string;
        v: string;
      }>;
    };
    const rows = (json.data ?? [])
      .map((d) => ({
        time: Number(d.t),
        open: Number(d.o),
        high: Number(d.h),
        low: Number(d.l),
        close: Number(d.c),
        volume: Number(d.v),
      }))
      .filter((c) => Number.isFinite(c.close) && c.close > 0)
      .sort((a, b) => a.time - b.time);

    klineCache.set(key, { ts: now, data: rows });
    return rows;
  } catch {
    return cached?.data ?? [];
  }
}
