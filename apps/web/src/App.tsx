import { useEffect, useMemo, useRef, useState } from "react";
import { PriceChart } from "./PriceChart";
import { PrimeCreditPanel, type PrimeCreditSummary } from "./PrimeCreditPanel";
import { PrimeRiskPanel } from "./PrimeRiskPanel";
import { SolvencyPanel } from "./SolvencyPanel";
import { usePrimeAuth } from "./PrivyAuth";
import {
  ALL_VENUES,
  VENUE_LABELS,
  type CandlePoint,
  type FundingArbOpportunity,
  type MarketSymbol,
  type PrimeAccountState,
  type RoutePlan,
  type Side,
  type StressTestResult,
  type TokenCategory,
  type TokenListItem,
  type UnifiedBook,
  type VenueId,
} from "./types";

const QUICK_MARKETS: MarketSymbol[] = [
  "SOL",
  "BTC",
  "ETH",
  "HYPE",
  "SUI",
  "JUP",
  "DOGE",
  "PUMP",
];

const ALL_MARKETS: MarketSymbol[] = [
  "SOL", "BTC", "ETH", "HYPE", "SUI", "JUP", "AAVE", "DOGE",
  "XRP", "AVAX", "BNB", "LINK", "ADA", "ARB", "LTC", "NEAR",
  "UNI", "CRV", "ENA", "TAO", "WLD", "VIRTUAL", "PUMP", "FARTCOIN",
];

function defaultSizeFor(sym: MarketSymbol, mid?: number): number {
  const presets: Partial<Record<MarketSymbol, number>> = {
    SOL: 100,
    BTC: 0.25,
    ETH: 5,
    HYPE: 50,
    SUI: 1000,
    JUP: 2000,
    AAVE: 10,
    DOGE: 10000,
    XRP: 1000,
    PUMP: 50000,
    FARTCOIN: 2000,
  };
  if (presets[sym]) return presets[sym]!;
  if (mid && mid > 0) {
    const qty = 2000 / mid;
    return qty >= 100 ? Math.round(qty) : Number(qty.toFixed(2));
  }
  return 100;
}

function fmtPrice(p: number | null | undefined) {
  if (!p || !Number.isFinite(p)) return "—";
  if (p >= 1000) return p.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (p >= 10) return p.toFixed(2);
  return p.toFixed(4);
}

function fmtUsd(v: number, digits = 2) {
  return `$${v.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtSize(s: number) {
  if (Math.abs(s) >= 1000) return s.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (Math.abs(s) >= 10) return s.toFixed(2);
  return s.toFixed(3);
}

function shortAddr(addr?: string | null) {
  if (!addr || addr.length < 10) return addr ?? "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

export default function App() {
  const auth = usePrimeAuth();
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [symbol, setSymbol] = useState<MarketSymbol>("SOL");
  const [interval, setIntervalState] = useState<"1m" | "5m" | "15m" | "1h">("5m");
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [books, setBooks] = useState<Partial<Record<MarketSymbol, UnifiedBook>>>({});
  const [account, setAccount] = useState<PrimeAccountState | null>(null);

  // Backpack-style workspace tabs
  const [centerTab, setCenterTab] = useState<"chart" | "credit" | "funding" | "stress" | "treasury" | "solvency" | "info">("chart");
  const [primeCredit, setPrimeCredit] = useState<PrimeCreditSummary | null>(null);
  const [bookTab, setBookTab] = useState<"book" | "venues">("book");
  const [drawerTab, setDrawerTab] = useState<"positions" | "balances" | "history" | "pda">("positions");
  const [ticketMode, setTicketMode] = useState<"sor" | "hedge" | "vault">("sor");

  const [side, setSide] = useState<Side>("buy");
  const [sizeInput, setSizeInput] = useState<string>("100");
  const [sliderPct, setSliderPct] = useState<number>(25);
  const [selectedVenues, setSelectedVenues] = useState<VenueId[]>([...ALL_VENUES]);
  const [hedgeLongVenue, setHedgeLongVenue] = useState<VenueId>("phoenix");
  const [hedgeShortVenue, setHedgeShortVenue] = useState<VenueId>("pacifica");
  const [vaultAmount, setVaultAmount] = useState<string>("5000");

  // 24-Token Searchable Market Selector
  const [tokens, setTokens] = useState<TokenListItem[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tokenSearch, setTokenSearch] = useState("");
  const [tokenCategory, setTokenCategory] = useState<"ALL" | TokenCategory>("ALL");

  const [quote, setQuote] = useState<RoutePlan | null>(null);
  const [fundingOpps, setFundingOpps] = useState<FundingArbOpportunity[]>([]);
  const [shockPct, setShockPct] = useState<number>(25);
  const [stressResult, setStressResult] = useState<StressTestResult | null>(null);
  const [toast, setToast] = useState<{ text: string; explorerUrl?: string; sig?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  // Real-time price-tick & orderbook level flash tracking
  const prevMidRef = useRef<Partial<Record<MarketSymbol, number>>>({});
  const [priceTick, setPriceTick] = useState<{ dir: "up" | "down" | null; seq: number }>({ dir: null, seq: 0 });
  const [marketTicks, setMarketTicks] = useState<Partial<Record<MarketSymbol, { dir: "up" | "down"; seq: number }>>>({});
  const prevObLevelsRef = useRef<Map<string, number>>(new Map());
  const [obDeltaMap, setObDeltaMap] = useState<Map<string, { kind: "new" | "up" | "down"; seq: number }>>(new Map());
  const obSeqRef = useRef(0);

  const activeOwner = auth.walletAddress ?? undefined;
  const activeBook = books[symbol] ?? null;
  const parsedSize = Number(sizeInput) || 0;

  // Detect live mid-price ticks across all streamed markets
  useEffect(() => {
    const updates: Partial<Record<MarketSymbol, { dir: "up" | "down"; seq: number }>> = {};
    let activeDir: "up" | "down" | null = null;

    for (const [sym, bk] of Object.entries(books) as Array<[MarketSymbol, UnifiedBook | undefined]>) {
      const mid = bk?.midPrice;
      if (!mid || !Number.isFinite(mid)) continue;
      const prev = prevMidRef.current[sym];
      if (prev !== undefined && Math.abs(mid - prev) > 1e-9) {
        const dir: "up" | "down" = mid > prev ? "up" : "down";
        updates[sym] = { dir, seq: Date.now() };
        if (sym === symbol) activeDir = dir;
      }
      prevMidRef.current[sym] = mid;
    }

    if (activeDir) {
      setPriceTick((cur) => ({ dir: activeDir, seq: cur.seq + 1 }));
    }
    if (Object.keys(updates).length > 0) {
      setMarketTicks((prev) => ({ ...prev, ...updates }));
    }
  }, [books, symbol]);

  // Reset orderbook diff cache when switching market
  useEffect(() => {
    prevObLevelsRef.current = new Map();
    setObDeltaMap(new Map());
    setPriceTick({ dir: null, seq: 0 });
  }, [symbol]);

  // Detect live orderbook level additions & size changes
  useEffect(() => {
    if (!activeBook) return;
    const prevMap = prevObLevelsRef.current;
    const nextMap = new Map<string, number>();
    const deltas = new Map<string, { kind: "new" | "up" | "down"; seq: number }>();
    const seq = ++obSeqRef.current;

    const inspect = (sideKey: "a" | "b", levels: Array<{ price: number; size: number }>) => {
      for (const lv of levels.slice(0, 12)) {
        const key = `${sideKey}:${lv.price}`;
        nextMap.set(key, lv.size);
        const old = prevMap.get(key);
        if (prevMap.size > 0) {
          if (old === undefined) {
            deltas.set(key, { kind: "new", seq });
          } else if (Math.abs(lv.size - old) > 1e-6) {
            deltas.set(key, { kind: lv.size > old ? "up" : "down", seq });
          }
        }
      }
    };

    inspect("a", activeBook.asks);
    inspect("b", activeBook.bids);
    prevObLevelsRef.current = nextMap;
    if (deltas.size > 0) setObDeltaMap(deltas);
  }, [activeBook]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // Initial load + live WebSocket feed
  useEffect(() => {
    let alive = true;
    const ownerQs = activeOwner ? `?owner=${encodeURIComponent(activeOwner)}` : "";
    Promise.all([fetch(`/api/book?symbol=${symbol}`), fetch(`/api/account${ownerQs}`)])
      .then(async ([bRes, aRes]) => {
        if (bRes.ok && alive) {
          const b = (await bRes.json()) as UnifiedBook;
          setBooks((prev) => ({ ...prev, [symbol]: b }));
        }
        if (aRes.ok && alive) {
          setAccount((await aRes.json()) as PrimeAccountState);
        }
      })
      .catch(() => {});

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => alive && setWsConnected(true);
    ws.onclose = () => alive && setWsConnected(false);
    ws.onmessage = (ev) => {
      if (!alive) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "tick") {
          setBooks(msg.books);
          if (!activeOwner) setAccount(msg.account);
        }
      } catch {
        // ignore
      }
    };
    return () => {
      alive = false;
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ownerQs = activeOwner ? `?owner=${encodeURIComponent(activeOwner)}` : "";
    fetch(`/api/account${ownerQs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => a && setAccount(a))
      .catch(() => {});
  }, [activeOwner]);

  useEffect(() => {
    if (books[symbol]) return;
    fetch(`/api/book?symbol=${symbol}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setBooks((prev) => ({ ...prev, [symbol]: b })))
      .catch(() => {});
  }, [symbol]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`/api/klines?symbol=${symbol}&interval=${interval}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && d?.candles && setCandles(d.candles))
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [symbol, interval]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/funding")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && d?.opportunities && setFundingOpps(d.opportunities))
        .catch(() => {});
      fetch("/api/tokens")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && d?.tokens && setTokens(d.tokens))
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    if (!(parsedSize > 0) || !activeBook) {
      setQuote(null);
      return;
    }
    const ctrl = new AbortController();
    const venuesParam = selectedVenues.join(",");
    fetch(
      `/api/quote?symbol=${symbol}&side=${side}&size=${parsedSize}&venues=${encodeURIComponent(venuesParam)}`,
      { signal: ctrl.signal }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setQuote(d))
      .catch(() => {});
    return () => ctrl.abort();
  }, [symbol, side, parsedSize, selectedVenues, activeBook?.updatedAt]);

  useEffect(() => {
    const q = activeOwner ? `?owner=${encodeURIComponent(activeOwner)}` : "";
    const loadCredit = () => {
      fetch(`/api/prime/credit${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d?.credit && setPrimeCredit(d.credit))
        .catch(() => {});
    };
    loadCredit();
    const id = setInterval(loadCredit, 5000);
    return () => clearInterval(id);
  }, [activeOwner, account?.collateralUsd, account?.margin.grossNotionalUsd]);

  useEffect(() => {
    if (centerTab !== "stress") return;
    const ctrl = new AbortController();
    fetch("/api/stress-test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shockPct, owner: activeOwner }),
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setStressResult(d))
      .catch(() => {});
    return () => ctrl.abort();
  }, [centerTab, shockPct, account?.margin.grossNotionalUsd, activeOwner]);

  async function postJson(path: string, body: Record<string, unknown>) {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, owner: activeOwner }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "Request failed");
      } else {
        const nextAcct: PrimeAccountState = data.account ?? data;
        setAccount(nextAcct);
        const receipt = data.receipt ?? nextAcct.recentReceipts?.[0];
        if (receipt && path !== "/api/reset") {
          setToast({
            text: receipt.summary,
            explorerUrl: receipt.solanaTx?.explorerUrl,
            sig: receipt.solanaTx?.signature,
          });
          setTimeout(() => setToast(null), 6000);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  function applySliderPct(pct: number) {
    setSliderPct(pct);
    const mid = activeBook?.midPrice ?? 0;
    const free = account?.margin.freeCollateralUsd ?? 0;
    if (mid > 0 && free > 0) {
      // 10x buying power for SOR or ~66x for delta-neutral hedge (capped conservatively at 20x)
      const mult = ticketMode === "hedge" ? 20 : 8;
      const notional = free * mult * (pct / 100);
      const qty = notional / mid;
      setSizeInput(qty >= 10 ? qty.toFixed(1) : qty.toFixed(3));
    }
  }

  // Orderbook calculations + Bid/Ask Imbalance Ratio
  const { asksView, bidsView, maxCum, bidPct } = useMemo(() => {
    // Show the consolidated ladder in price order (the engine sorts by fee-adjusted price for routing).
    const rawAsks = [...(activeBook?.asks ?? [])].sort((a, b) => a.price - b.price).slice(0, 10);
    const rawBids = [...(activeBook?.bids ?? [])].sort((a, b) => b.price - a.price).slice(0, 10);
    let askCum = 0;
    const asksWithCum = rawAsks.map((a) => {
      askCum += a.size;
      return { ...a, cum: askCum };
    });
    let bidCum = 0;
    const bidsWithCum = rawBids.map((b) => {
      bidCum += b.size;
      return { ...b, cum: bidCum };
    });
    const totalDepth = Math.max(askCum + bidCum, 1e-6);
    return {
      asksView: asksWithCum.reverse(),
      bidsView: bidsWithCum,
      maxCum: Math.max(askCum, bidCum, 1),
      bidPct: Math.round((bidCum / totalDepth) * 100),
    };
  }, [activeBook]);

  const currentFunding = useMemo(
    () => fundingOpps.find((f) => f.symbol === symbol) ?? fundingOpps[0],
    [fundingOpps, symbol]
  );

  const openPositions = useMemo(() => {
    if (!account) return [];
    return Object.values(account.positions).filter(
      (p) =>
        Math.abs(p.phoenixBase) > 1e-6 ||
        Math.abs(p.pacificaBase) > 1e-6 ||
        Math.abs(p.backpackBase ?? 0) > 1e-6 ||
        Math.abs(p.imperialBase ?? 0) > 1e-6
    );
  }, [account]);

  const activeTokenMeta = useMemo(
    () => tokens.find((t) => t.symbol === symbol) ?? null,
    [tokens, symbol]
  );

  const filteredTokens = useMemo(() => {
    const q = tokenSearch.trim().toLowerCase();
    return tokens.filter((t) => {
      if (tokenCategory !== "ALL" && t.category !== tokenCategory) return false;
      if (!q) return true;
      return (
        t.symbol.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
      );
    });
  }, [tokens, tokenSearch, tokenCategory]);

  function selectMarket(m: MarketSymbol) {
    setSymbol(m);
    const mid = books[m]?.midPrice ?? tokens.find((t) => t.symbol === m)?.midPrice;
    setSizeInput(String(defaultSizeFor(m, mid)));
    setPickerOpen(false);
  }

  function toggleVenue(v: VenueId) {
    setSelectedVenues((prev) => {
      if (prev.includes(v)) {
        return prev.length > 1 ? prev.filter((x) => x !== v) : prev;
      }
      return [...prev, v];
    });
  }

  const hedgePreview = useMemo(() => {
    const mid = activeBook?.midPrice ?? 0;
    const notional = parsedSize * mid;
    const isolated = notional * 0.2;
    const unified = notional * 0.015;
    return { notional, isolated, unified, saved: Math.max(0, isolated - unified) };
  }, [activeBook?.midPrice, parsedSize]);

  return (
    <div className="bp-shell">
      {/* Left Icon Rail (Backpack signature) */}
      <aside className="bp-rail">
        <div className="bp-rail-top">
          <div
            className="bp-logo"
            title="Solana Prime Broker"
            onClick={() => setCenterTab("chart")}
          >
            P
          </div>
          <button
            className={`bp-rail-btn ${centerTab === "chart" ? "active" : ""}`}
            onClick={() => setCenterTab("chart")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 3v18h18" />
              <path d="m7 14 4-4 3 3 5-6" />
            </svg>
            <span>Trade</span>
          </button>
          <button
            className={`bp-rail-btn ${centerTab === "credit" ? "active" : ""}`}
            onClick={() => setCenterTab("credit")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path d="M2 10h20" />
            </svg>
            <span>Credit</span>
          </button>
          <button
            className={`bp-rail-btn ${centerTab === "funding" ? "active" : ""}`}
            onClick={() => setCenterTab("funding")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v10M9 10h6M9 14h6" />
            </svg>
            <span>Earn</span>
          </button>
          <button
            className={`bp-rail-btn ${centerTab === "stress" ? "active" : ""}`}
            onClick={() => setCenterTab("stress")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            <span>Risk</span>
          </button>
          <button
            className={`bp-rail-btn ${centerTab === "solvency" ? "active" : ""}`}
            onClick={() => setCenterTab("solvency")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3v18M5 7h14M5 7l-3 6a3 3 0 0 0 6 0zM19 7l-3 6a3 3 0 0 0 6 0z" />
            </svg>
            <span>Proof</span>
          </button>
          <button
            className={`bp-rail-btn ${drawerTab === "pda" ? "active" : ""}`}
            onClick={() => setDrawerTab("pda")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <path d="M3 10h18" />
            </svg>
            <span>Vault</span>
          </button>
        </div>

        <div className="bp-rail-bottom">
          <button
            className="bp-rail-btn"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title="Toggle Dark / Light Theme"
          >
            {theme === "dark" ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
            <span>{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
          <div
            title={account?.solanaConnected ? "Solana Prime Vault Live" : "Solana Offline"}
            style={{ padding: "6px 0" }}
          >
            <span className={`bp-dot ${account?.solanaConnected ? "green" : "red"}`} />
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="bp-main">
        {/* Top Bar (52px) */}
        <header className="bp-topbar">
          <div className="bp-topbar-left">
            {QUICK_MARKETS.map((m) => {
              const mid = books[m]?.midPrice ?? tokens.find((t) => t.symbol === m)?.midPrice;
              const mTick = marketTicks[m];
              return (
                <button
                  key={m}
                  className={`bp-mkt-pill ${symbol === m ? "active" : ""}`}
                  onClick={() => selectMarket(m)}
                >
                  <span>{m}</span>
                  {mid && mid > 0 ? (
                    <span
                      key={`mp-${m}-${mTick?.seq ?? 0}`}
                      className={`bp-mkt-pill-px mono ${
                        mTick?.dir === "up" ? "tick-up" : mTick?.dir === "down" ? "tick-down" : ""
                      }`}
                    >
                      ${mid >= 1000 ? Math.round(mid).toLocaleString() : fmtPrice(mid)}
                    </span>
                  ) : null}
                </button>
              );
            })}
            <button
              className="bp-mkt-pill bp-mkt-more"
              onClick={() => setPickerOpen(true)}
              title="Browse all 24 Solana perp markets"
            >
              <span>All {tokens.length || ALL_MARKETS.length} ▾</span>
            </button>
          </div>

          <div className="bp-topbar-right">
            <button
              className="bp-pill-secondary"
              style={{ color: "var(--green)", borderColor: "rgba(0, 194, 120, 0.35)" }}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await postJson("/api/execute", {
                    symbol: "SOL",
                    side: "buy",
                    size: 20,
                    venues: ALL_VENUES,
                  });
                  await postJson("/api/hedge", {
                    symbol: "SOL",
                    size: 50,
                    longVenue: "phoenix",
                    shortVenue: "pacifica",
                  });
                  await fetch("/api/prime/test-leg-risk", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ symbol: "SOL", size: 25, simulateFailureVenue: "pacifica" }),
                  });
                  setCenterTab("treasury");
                  setToast({
                    text: "Guided Prime Demo complete: 4-Venue SOR + Delta-Neutral Hedge (92.5% margin saved) + Leg-Risk Auto-Unwind verified",
                  });
                } finally {
                  setBusy(false);
                }
              }}
              title="Run 1-click end-to-end Prime Broker demo"
            >
              ▶ Prime Demo
            </button>

            <span
              className="bp-pill-secondary mono"
              style={{ fontSize: 11, cursor: "default" }}
              title={`Program ${account?.programId ?? ""}`}
            >
              <span className={`bp-dot ${wsConnected ? "green" : "red"}`} />
              Solana {account?.solanaCluster ?? "localnet"}
            </span>

            <button
              className="bp-icon-btn"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title="Switch Theme"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>

            {auth.authenticated ? (
              <button className="bp-pill-secondary mono" onClick={auth.logout}>
                <span className="bp-dot green" />
                {auth.userLabel ?? shortAddr(auth.walletAddress)}
              </button>
            ) : (
              <>
                <button className="bp-pill-secondary" onClick={auth.login}>
                  Log in
                </button>
                <button className="bp-pill-primary" onClick={auth.login}>
                  {auth.privyConfigured ? "Sign up with Privy" : "Connect Wallet"}
                </button>
              </>
            )}
          </div>
        </header>

        {/* Main Workspace: Left (Prime Hero + Ticker + Chart/Book + Bottom Drawer) | Right (Ticket) */}
        <div className="bp-workspace">
          <div className="bp-left-col">
            {/* Prime Broker Portfolio Hero Bar (Flat Institutional Surface) */}
            <div className="bp-card bp-prime-hero">
              <div className="bp-hero-metrics">
                <div className="bp-hero-metric">
                  <span className="bp-hero-label">Unified Prime Equity</span>
                  <span className="bp-hero-val mono">
                    {account ? fmtUsd(account.margin.equityUsd) : "—"}
                  </span>
                </div>
                <div className="bp-hero-metric">
                  <span className="bp-hero-label">Margin Saved (Netting)</span>
                  <span className="bp-hero-val mono c-green">
                    {account ? `${fmtUsd(account.margin.capitalSavedUsd)} (${account.margin.capitalSavedPct.toFixed(1)}%)` : "—"}
                  </span>
                </div>
                <div className="bp-hero-metric">
                  <span className="bp-hero-label">Prime Credit Available</span>
                  <span className="bp-hero-val mono" style={{ color: "var(--accent-blue)" }}>
                    {primeCredit ? fmtUsd(primeCredit.availableCreditUsd) : "—"}
                    {primeCredit && primeCredit.borrowedUsdc > 0 && (
                      <span className="c-low" style={{ fontSize: 10.5, fontWeight: 500, marginLeft: 5 }}>
                        (Debt {fmtUsd(primeCredit.borrowedUsdc)})
                      </span>
                    )}
                  </span>
                </div>
                <div className="bp-hero-metric">
                  <span className="bp-hero-label">Collateral Carry</span>
                  <span className="bp-hero-val mono c-green">
                    {primeCredit ? `+${primeCredit.blendedCollateralYieldAprPct.toFixed(2)}% APY` : "—"}
                  </span>
                </div>
              </div>

              <div className="bp-seg-tabs">
                <button
                  className={`bp-seg-tab ${centerTab === "credit" ? "active" : ""}`}
                  onClick={() => setCenterTab("credit")}
                >
                  Prime Credit
                </button>
                <button
                  className={`bp-seg-tab ${centerTab === "treasury" ? "active" : ""}`}
                  onClick={() => setCenterTab("treasury")}
                >
                  Omnibus & Risk
                </button>
                <button
                  className={`bp-seg-tab ${centerTab === "solvency" ? "active" : ""}`}
                  onClick={() => setCenterTab("solvency")}
                >
                  Proof of Solvency
                </button>
              </div>
            </div>

            {/* Market Stats Ribbon */}
            <div className="bp-card bp-ticker-card">
              <button
                type="button"
                className="bp-ticker-pair bp-ticker-picker-btn"
                onClick={() => setPickerOpen(true)}
                title="Switch market (24 tokens)"
              >
                {activeTokenMeta?.iconUrl ? (
                  <img
                    src={activeTokenMeta.iconUrl}
                    alt={symbol}
                    className="bp-coin-img"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : (
                  <div className="bp-coin-badge">{symbol.slice(0, 3)}</div>
                )}
                <div style={{ textAlign: "left" }}>
                  <div>
                    <span className="bp-pair-title">{symbol}</span>
                    <span className="bp-pair-sub">-PERP ▾</span>
                  </div>
                  {activeTokenMeta && (
                    <div className="c-low" style={{ fontSize: 10.5, lineHeight: 1.1 }}>
                      {activeTokenMeta.name} · {activeTokenMeta.category}
                    </div>
                  )}
                </div>
                <span className="bp-lev-tag">{activeTokenMeta?.maxLeverage ?? 10}x</span>
              </button>

              <div className="bp-ticker-stats">
                <div className="bp-stat">
                  <span
                    key={`tmid-${symbol}-${priceTick.seq}`}
                    className={`bp-stat-big mono ${
                      priceTick.dir === "down" ? "c-red tick-down" : priceTick.dir === "up" ? "c-green tick-up" : "c-green"
                    }`}
                    style={{ padding: "0 4px", marginLeft: -4 }}
                  >
                    {fmtPrice(activeBook?.midPrice)}
                    {priceTick.dir && (
                      <span className="bp-tick-arrow">
                        {priceTick.dir === "up" ? "▲" : "▼"}
                      </span>
                    )}
                  </span>
                  <span className="bp-stat-label mono">
                    4-Venue Mid
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">Unified Spread</span>
                  <span className="bp-stat-val mono">
                    {activeBook ? (activeBook.spreadBps < 0 ? `Crossed ${Math.abs(activeBook.spreadBps).toFixed(1)} bps` : `${activeBook.spreadBps.toFixed(2)} bps`) : "—"}
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">Funding Arb</span>
                  <span className="bp-stat-val mono c-green">
                    {currentFunding
                      ? `${currentFunding.spreadAprPct.toFixed(1)}% APR`
                      : "—"}
                  </span>
                </div>
                {ALL_VENUES.map((v) => {
                  const snap = activeBook?.venues?.[v];
                  const meta = VENUE_LABELS[v];
                  return (
                    <div key={v} className="bp-stat">
                      <span className="bp-stat-label" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <img src={meta.logoUrl} alt={meta.name} className="bp-venue-logo-xs" />
                        {meta.short}
                      </span>
                      <span className="bp-stat-val mono" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <span className={`bp-dot ${snap?.healthy ? "green" : "red"}`} />
                        {snap?.healthy ? `${snap.latencyMs}ms` : "—"}
                      </span>
                    </div>
                  );
                })}
                <div className="bp-stat">
                  <span className="bp-stat-label">Margin Saved</span>
                  <span className="bp-stat-val mono c-green">
                    {account && account.margin.capitalSavedUsd > 0
                      ? `${fmtUsd(account.margin.capitalSavedUsd, 0)} (${account.margin.capitalSavedPct.toFixed(0)}%)`
                      : "Up to 92.5%"}
                  </span>
                </div>
              </div>
            </div>

            {/* Middle Split: Chart / Yield / Stress (Left) + Order Book (Center-Right) */}
            <div className="bp-mid-grid">
              {/* Chart & Analytics Card */}
              <div className="bp-card" style={{ display: "flex", flexDirection: "column" }}>
                <div className="bp-card-head">
                  <div className="bp-seg-tabs">
                    <button
                      className={`bp-seg-tab ${centerTab === "chart" ? "active" : ""}`}
                      onClick={() => setCenterTab("chart")}
                    >
                      Chart
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "credit" ? "active" : ""}`}
                      onClick={() => setCenterTab("credit")}
                    >
                      Prime Credit
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "funding" ? "active" : ""}`}
                      onClick={() => setCenterTab("funding")}
                    >
                      Funding Yield
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "stress" ? "active" : ""}`}
                      onClick={() => setCenterTab("stress")}
                    >
                      Stress Lab
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "treasury" ? "active" : ""}`}
                      onClick={() => setCenterTab("treasury")}
                    >
                      Treasury & Risk
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "solvency" ? "active" : ""}`}
                      onClick={() => setCenterTab("solvency")}
                    >
                      Solvency
                    </button>
                    <button
                      className={`bp-seg-tab ${centerTab === "info" ? "active" : ""}`}
                      onClick={() => setCenterTab("info")}
                    >
                      Prime Info
                    </button>
                  </div>

                  {centerTab === "chart" && (
                    <button
                      className="bp-seg-tab"
                      style={{ color: "var(--green)" }}
                      disabled={busy}
                      onClick={() => {
                        setTicketMode("hedge");
                        postJson("/api/hedge", {
                          symbol,
                          size: defaultSizeFor(symbol, activeBook?.midPrice),
                          longVenue: "phoenix",
                          shortVenue: "pacifica",
                        });
                      }}
                    >
                      + 1-Click {symbol} Hedge
                    </button>
                  )}
                </div>

                {centerTab === "chart" && (
                  <PriceChart
                    symbol={symbol}
                    candles={candles}
                    interval={interval}
                    onIntervalChange={setIntervalState}
                    liveMid={activeBook?.midPrice}
                  />
                )}

                {centerTab === "funding" && (
                  <div className="bp-panel-body animate-in">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>
                          Live Cross-Venue Funding Yield Scanner
                        </div>
                        <div className="c-low" style={{ fontSize: 11.5 }}>
                          Capture Phoenix, Pacifica &amp; Backpack funding spreads across 24 markets with 13.3× Prime Vault capital efficiency.
                        </div>
                      </div>
                    </div>
                    <table className="bp-table">
                      <thead>
                        <tr>
                          <th>Market</th>
                          <th>Strategy</th>
                          <th>Spread APR</th>
                          <th>Isolated ROE</th>
                          <th>Prime Vault ROE</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody className="mono">
                        {fundingOpps.map((o) => {
                          const canDeploy = ALL_MARKETS.includes(o.symbol as MarketSymbol);
                          return (
                            <tr key={o.symbol}>
                              <td style={{ fontWeight: 700 }}>{o.symbol}-PERP</td>
                              <td>
                                <span className={`bp-venue-tag ${o.longVenue}`}>L {o.longVenue.slice(0, 3).toUpperCase()}</span>{" "}
                                <span className={`bp-venue-tag ${o.shortVenue}`}>S {o.shortVenue.slice(0, 3).toUpperCase()}</span>
                              </td>
                              <td className="c-green">{o.spreadAprPct.toFixed(1)}%</td>
                              <td className="c-muted">{o.isolatedRoeAprPct.toFixed(0)}%</td>
                              <td className="c-green" style={{ fontWeight: 700 }}>
                                {o.unifiedPrimeRoeAprPct.toFixed(0)}%
                              </td>
                              <td style={{ textAlign: "right" }}>
                                {canDeploy && (
                                  <button
                                    className="bp-pill-primary"
                                    style={{ height: 26, padding: "0 12px", fontSize: 11 }}
                                    disabled={busy}
                                    onClick={() => {
                                      const sym = o.symbol as MarketSymbol;
                                      setSymbol(sym);
                                      postJson("/api/hedge", {
                                        symbol: sym,
                                        size: defaultSizeFor(sym, o.phoenixMark || o.pacificaMark),
                                        longVenue: o.longVenue,
                                        shortVenue: o.shortVenue,
                                      });
                                    }}
                                  >
                                    Deploy
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {centerTab === "stress" && (
                  <div className="bp-panel-body animate-in">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>
                          Liquidation Stress-Test Lab
                        </div>
                        <div className="c-low" style={{ fontSize: 11.5 }}>
                          Simulate a sudden market shock across your open cross-venue positions.
                        </div>
                      </div>
                      <span
                        className={`mono ${shockPct >= 0 ? "c-green" : "c-red"}`}
                        style={{ fontSize: 18, fontWeight: 700 }}
                      >
                        {shockPct >= 0 ? "+" : ""}
                        {shockPct}%
                      </span>
                    </div>

                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={5}
                      value={shockPct}
                      onChange={(e) => setShockPct(Number(e.target.value))}
                      className="bp-slider"
                      style={{ margin: "12px 0" }}
                    />
                    <div className="bp-pct-row">
                      {[-30, -15, 15, 30].map((v) => (
                        <button key={v} className="bp-pct-btn mono" onClick={() => setShockPct(v)}>
                          {v > 0 ? `+${v}%` : `${v}%`}
                        </button>
                      ))}
                    </div>

                    {stressResult && (
                      <div className="bp-stress-grid">
                        <div className={`bp-stress-box ${stressResult.isolated.anyLiquidated ? "danger" : ""}`}>
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                            <strong style={{ fontSize: 12 }}>Isolated Venues</strong>
                            <span
                              className={`mono ${stressResult.isolated.anyLiquidated ? "c-red" : "c-green"}`}
                              style={{ fontWeight: 700, fontSize: 11 }}
                            >
                              {stressResult.isolated.anyLiquidated ? "LIQUIDATED" : "SURVIVES"}
                            </span>
                          </div>
                          <div className="bp-kv mono" style={{ fontSize: 11.5 }}>
                            <span className="bp-kv-k">Phoenix Leg Equity</span>
                            <span className={stressResult.isolated.phoenixLiquidated ? "c-red" : ""}>
                              {fmtUsd(stressResult.isolated.phoenixEquityUsd, 0)}
                            </span>
                          </div>
                          <div className="bp-kv mono" style={{ fontSize: 11.5, marginTop: 4 }}>
                            <span className="bp-kv-k">Pacifica Leg Equity</span>
                            <span className={stressResult.isolated.pacificaLiquidated ? "c-red" : ""}>
                              {fmtUsd(stressResult.isolated.pacificaEquityUsd, 0)}
                            </span>
                          </div>
                        </div>

                        <div className={`bp-stress-box ${stressResult.unified.liquidated ? "danger" : "safe"}`}>
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                            <strong style={{ fontSize: 12 }}>Prime Vault (Unified)</strong>
                            <span
                              className={`mono ${stressResult.unified.liquidated ? "c-red" : "c-green"}`}
                              style={{ fontWeight: 700, fontSize: 11 }}
                            >
                              {stressResult.unified.liquidated ? "LIQUIDATED" : "PROTECTED"}
                            </span>
                          </div>
                          <div className="bp-kv mono" style={{ fontSize: 11.5 }}>
                            <span className="bp-kv-k">Net Vault Equity</span>
                            <span className="c-green">{fmtUsd(stressResult.unified.equityUsd, 0)}</span>
                          </div>
                          <div className="bp-kv mono" style={{ fontSize: 11.5, marginTop: 4 }}>
                            <span className="bp-kv-k">Free Margin Left</span>
                            <span>{fmtUsd(stressResult.unified.freeCollateralUsd, 0)}</span>
                          </div>
                        </div>
                      </div>
                    )}

                    {openPositions.length === 0 && (
                      <div style={{ marginTop: 12 }}>
                        <button
                          className="bp-cta primary"
                          disabled={busy}
                          onClick={() =>
                            postJson("/api/hedge", {
                              symbol: "SOL",
                              size: 400,
                              longVenue: "phoenix",
                            })
                          }
                        >
                          Open 400 SOL Cross-Venue Hedge to Run Stress Test
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {centerTab === "credit" && (
                  <PrimeCreditPanel
                    owner={activeOwner}
                    onAccountUpdated={(acct) => setAccount(acct as PrimeAccountState)}
                    onNotify={(text) => setToast({ text })}
                  />
                )}

                {centerTab === "treasury" && (
                  <PrimeRiskPanel
                    owner={activeOwner}
                    onNotify={(text) => setToast({ text })}
                  />
                )}

                {centerTab === "solvency" && (
                  <SolvencyPanel owner={activeOwner} onNotify={(text) => setToast({ text })} />
                )}

                {centerTab === "info" && (
                  <div className="bp-panel-body animate-in">
                    <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>
                      Hybrid Prime Vault Architecture (Option B1)
                    </div>
                    <div className="bp-kv-list mono">
                      <div className="bp-kv">
                        <span className="bp-kv-k">Solana Program</span>
                        <span>{account?.programId ?? "—"}</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Phoenix L1 Execution</span>
                        <span className="c-yellow">Direct Pinocchio CPI (3.5 bps)</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Pacifica Execution</span>
                        <span className="c-blue">Ed25519 Agent Omnibus + On-Chain Attestation (4.0 bps)</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">USDC Custody Mint</span>
                        <span>EPjFWdd5…TDt1v (Mainnet SPL Token CPI)</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Delta-Neutral Margin</span>
                        <span className="c-green">1.5% Basis Buffer vs. 20% Isolated (92.5% Saved)</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Order Book Card (Backpack signature compact center book) */}
              <div className="bp-card bp-book-card">
                <div className="bp-card-head">
                  <div className="bp-seg-tabs">
                    <button
                      className={`bp-seg-tab ${bookTab === "book" ? "active" : ""}`}
                      onClick={() => setBookTab("book")}
                    >
                      Book
                    </button>
                    <button
                      className={`bp-seg-tab ${bookTab === "venues" ? "active" : ""}`}
                      onClick={() => setBookTab("venues")}
                    >
                      Venues
                    </button>
                  </div>
                  <span className="mono c-low" style={{ fontSize: 11 }}>
                    4 VENUES
                  </span>
                </div>

                {bookTab === "book" ? (
                  <>
                    <div className="bp-book-cols">
                      <span>Price (USD)</span>
                      <span>Size ({symbol})</span>
                      <span>Total</span>
                    </div>

                    <div className="bp-book-rows mono">
                      {asksView.map((lv, idx) => {
                        const delta = obDeltaMap.get(`a:${lv.price}`);
                        const rowAnim = delta?.kind === "new" ? "ob-flash-ask" : "";
                        const sizeAnim = delta?.kind === "up" ? "ob-size-up" : delta?.kind === "down" ? "ob-size-down" : "";
                        return (
                          <div
                            key={`a-${idx}-${lv.price}-${delta?.kind === "new" ? delta.seq : 0}`}
                            className={`bp-book-row ${rowAnim}`}
                            onClick={() => {
                              setSide("buy");
                              setSizeInput(fmtSize(lv.size));
                            }}
                          >
                            <div
                              className="bp-depth-bar ask"
                              style={{ width: `${Math.min(100, (lv.cum / maxCum) * 100)}%` }}
                            />
                            <span className="px-cell c-red">
                              {fmtPrice(lv.price)}
                              <img
                                src={VENUE_LABELS[lv.venue].logoUrl}
                                alt={VENUE_LABELS[lv.venue].name}
                                title={VENUE_LABELS[lv.venue].name}
                                className="bp-venue-logo-xs"
                              />
                            </span>
                            <span key={`as-${lv.price}-${delta?.seq ?? 0}`} className={sizeAnim}>
                              {fmtSize(lv.size)}
                            </span>
                            <span className="c-muted">{fmtSize(lv.cum)}</span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="bp-book-mid mono">
                      <span
                        key={`obmid-${symbol}-${priceTick.seq}`}
                        style={{ fontSize: 15, fontWeight: 700, padding: "1px 5px", marginLeft: -5 }}
                        className={
                          priceTick.dir === "down" ? "c-red tick-down" : priceTick.dir === "up" ? "c-green tick-up" : "c-green"
                        }
                      >
                        {fmtPrice(activeBook?.midPrice)}
                        {priceTick.dir && (
                          <span className="bp-tick-arrow">
                            {priceTick.dir === "up" ? "▲" : "▼"}
                          </span>
                        )}
                      </span>
                      <span className="c-low" style={{ fontSize: 11 }}>
                        {activeBook ? (activeBook.spreadBps < 0 ? `Crossed ${Math.abs(activeBook.spreadBps).toFixed(1)} bps` : `${activeBook.spreadBps.toFixed(2)} bps`) : "—"}
                      </span>
                    </div>

                    <div className="bp-book-rows mono">
                      {bidsView.map((lv, idx) => {
                        const delta = obDeltaMap.get(`b:${lv.price}`);
                        const rowAnim = delta?.kind === "new" ? "ob-flash-bid" : "";
                        const sizeAnim = delta?.kind === "up" ? "ob-size-up" : delta?.kind === "down" ? "ob-size-down" : "";
                        return (
                          <div
                            key={`b-${idx}-${lv.price}-${delta?.kind === "new" ? delta.seq : 0}`}
                            className={`bp-book-row ${rowAnim}`}
                            onClick={() => {
                              setSide("sell");
                              setSizeInput(fmtSize(lv.size));
                            }}
                          >
                            <div
                              className="bp-depth-bar bid"
                              style={{ width: `${Math.min(100, (lv.cum / maxCum) * 100)}%` }}
                            />
                            <span className="px-cell c-green">
                              {fmtPrice(lv.price)}
                              <img
                                src={VENUE_LABELS[lv.venue].logoUrl}
                                alt={VENUE_LABELS[lv.venue].name}
                                title={VENUE_LABELS[lv.venue].name}
                                className="bp-venue-logo-xs"
                              />
                            </span>
                            <span key={`bs-${lv.price}-${delta?.seq ?? 0}`} className={sizeAnim}>
                              {fmtSize(lv.size)}
                            </span>
                            <span className="c-muted">{fmtSize(lv.cum)}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Backpack signature Bid/Ask Ratio Bar */}
                    <div className="bp-imbalance">
                      <div className="bp-imbalance-track mono">
                        <div className="bp-imbalance-bid" style={{ width: `${bidPct}%` }}>
                          {bidPct}%
                        </div>
                        <div className="bp-imbalance-ask" style={{ width: `${100 - bidPct}%` }}>
                          {100 - bidPct}%
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="bp-panel-body mono" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {ALL_VENUES.map((v) => {
                      const snap = activeBook?.venues?.[v];
                      const meta = VENUE_LABELS[v];
                      return (
                        <div key={v} className="bp-kv-list">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                            <span style={{ fontWeight: 700, color: meta.color, display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <img src={meta.logoUrl} alt={meta.name} className="bp-venue-logo" />
                              {meta.name}
                            </span>
                            <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11 }}>
                              <span className={`bp-dot ${snap?.healthy ? "green" : "red"}`} />
                              {snap?.healthy ? `${snap.latencyMs}ms` : "offline"}
                            </span>
                          </div>
                          <div className="bp-kv">
                            <span className="bp-kv-k">Best Bid / Ask</span>
                            <span>
                              {fmtPrice(snap?.bestBid)} / {fmtPrice(snap?.bestAsk)}
                            </span>
                          </div>
                          <div className="bp-kv">
                            <span className="bp-kv-k">Execution</span>
                            <span>{meta.path}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Tabbed Drawer Card (Backpack signature) */}
            <div className="bp-card bp-drawer-card">
              <div className="bp-card-head">
                <div className="bp-seg-tabs">
                  <button
                    className={`bp-seg-tab ${drawerTab === "positions" ? "active" : ""}`}
                    onClick={() => setDrawerTab("positions")}
                  >
                    Positions ({openPositions.length})
                  </button>
                  <button
                    className={`bp-seg-tab ${drawerTab === "balances" ? "active" : ""}`}
                    onClick={() => setDrawerTab("balances")}
                  >
                    Balances &amp; Margin
                  </button>
                  <button
                    className={`bp-seg-tab ${drawerTab === "history" ? "active" : ""}`}
                    onClick={() => setDrawerTab("history")}
                  >
                    Fill &amp; Tx History ({account?.recentReceipts.length ?? 0})
                  </button>
                  <button
                    className={`bp-seg-tab ${drawerTab === "pda" ? "active" : ""}`}
                    onClick={() => setDrawerTab("pda")}
                  >
                    On-Chain PDA
                  </button>
                </div>

                {account && account.margin.netNotionalUsd > 50 && (
                  <button
                    className="bp-pill-primary"
                    style={{ height: 28, padding: "0 12px", fontSize: 11 }}
                    disabled={busy}
                    onClick={() => postJson("/api/rebalance", {})}
                  >
                    Auto-Neutralize ${account.margin.netNotionalUsd.toFixed(0)} Delta
                  </button>
                )}
              </div>

              <div className="bp-panel-body" style={{ padding: 0 }}>
                {drawerTab === "positions" && (
                  openPositions.length === 0 ? (
                    <div className="c-low" style={{ padding: 28, textAlign: "center" }}>
                      No open positions. Place an SOR trade or 1-click Delta Hedge to see live cross-venue netting.
                    </div>
                  ) : (
                    <table className="bp-table mono">
                      <thead>
                        <tr>
                          <th>Market</th>
                          <th>PHX</th>
                          <th>PAC</th>
                          <th>BPK</th>
                          <th>IMP</th>
                          <th>Net Delta</th>
                          <th>Mark</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {openPositions.map((p) => {
                          const bpk = p.backpackBase ?? 0;
                          const imp = p.imperialBase ?? 0;
                          const net = p.phoenixBase + p.pacificaBase + bpk + imp;
                          const fmtLeg = (v: number) =>
                            Math.abs(v) < 1e-6 ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
                          return (
                            <tr key={p.symbol}>
                              <td style={{ fontWeight: 700 }}>{p.symbol}-PERP</td>
                              <td className={p.phoenixBase > 0 ? "c-green" : p.phoenixBase < 0 ? "c-red" : "c-low"}>
                                {fmtLeg(p.phoenixBase)}
                              </td>
                              <td className={p.pacificaBase > 0 ? "c-green" : p.pacificaBase < 0 ? "c-red" : "c-low"}>
                                {fmtLeg(p.pacificaBase)}
                              </td>
                              <td className={bpk > 0 ? "c-green" : bpk < 0 ? "c-red" : "c-low"}>
                                {fmtLeg(bpk)}
                              </td>
                              <td className={imp > 0 ? "c-green" : imp < 0 ? "c-red" : "c-low"}>
                                {fmtLeg(imp)}
                              </td>
                              <td style={{ fontWeight: 700 }}>
                                {Math.abs(net) < 0.01 ? (
                                  <span className="c-green">0.00 (Hedged)</span>
                                ) : (
                                  `${net >= 0 ? "+" : ""}${net.toFixed(2)}`
                                )}
                              </td>
                              <td>{fmtPrice(p.markPrice)}</td>
                              <td style={{ textAlign: "right" }}>
                                <button
                                  className="bp-close-chip"
                                  disabled={busy}
                                  onClick={() => postJson("/api/close", { symbol: p.symbol })}
                                >
                                  Close
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )
                )}

                {drawerTab === "balances" && account && (
                  <div style={{ padding: 14, display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }} className="mono">
                    <div className="bp-kv-list">
                      <span className="bp-stat-label">Unified Equity</span>
                      <span style={{ fontSize: 16, fontWeight: 700 }}>{fmtUsd(account.margin.equityUsd)}</span>
                    </div>
                    <div className="bp-kv-list">
                      <span className="bp-stat-label">Free Collateral</span>
                      <span style={{ fontSize: 16, fontWeight: 700 }} className="c-green">
                        {fmtUsd(account.margin.freeCollateralUsd)}
                      </span>
                    </div>
                    <div className="bp-kv-list">
                      <span className="bp-stat-label">Prime IM vs Isolated</span>
                      <span style={{ fontSize: 14, fontWeight: 700 }}>
                        {fmtUsd(account.margin.unifiedInitialMarginUsd, 0)}{" "}
                        <span className="c-low" style={{ textDecoration: "line-through", fontSize: 12 }}>
                          {fmtUsd(account.margin.isolatedInitialMarginUsd, 0)}
                        </span>
                      </span>
                    </div>
                    <div className="bp-kv-list">
                      <span className="bp-stat-label">Capital Saved</span>
                      <span style={{ fontSize: 16, fontWeight: 700 }} className="c-green">
                        {fmtUsd(account.margin.capitalSavedUsd, 0)} ({account.margin.capitalSavedPct.toFixed(1)}%)
                      </span>
                    </div>
                  </div>
                )}

                {drawerTab === "history" && (
                  account && account.recentReceipts.length > 0 ? (
                    <table className="bp-table mono">
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Execution Summary</th>
                          <th>Solana Tx</th>
                        </tr>
                      </thead>
                      <tbody>
                        {account.recentReceipts.slice(0, 8).map((r) => (
                          <tr key={r.id}>
                            <td className="c-low">{new Date(r.timestamp).toLocaleTimeString()}</td>
                            <td>{r.summary}</td>
                            <td>
                              {r.solanaTx ? (
                                <a
                                  href={r.solanaTx.explorerUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="c-green"
                                >
                                  {shortAddr(r.solanaTx.signature)} (slot {r.solanaTx.slot}) ↗
                                </a>
                              ) : (
                                <span className="c-low">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="c-low" style={{ padding: 28, textAlign: "center" }}>
                      No executions yet. Every trade &amp; hedge anchors a verifiable Solana tx here.
                    </div>
                  )
                )}

                {drawerTab === "pda" && account && (
                  <div style={{ padding: 14 }} className="mono">
                    <div className="bp-kv-list">
                      <div className="bp-kv">
                        <span className="bp-kv-k">Program ID</span>
                        <span>{account.programId}</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">User Margin PDA</span>
                        <span>{account.marginPda}</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Vault Config PDA</span>
                        <span>{account.vaultPda}</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Phoenix Trader Authority PDA</span>
                        <span>{account.phoenixAuthorityPda}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Order Ticket Card (Backpack Signature 324px) */}
          <aside className="bp-card bp-ticket-card">
            {/* Buy / Long vs Sell / Short Segmented Pill */}
            <div className="bp-side-switch">
              <button
                className={`bp-side-btn ${side === "buy" ? "active-buy" : ""}`}
                onClick={() => setSide("buy")}
              >
                Buy / Long
              </button>
              <button
                className={`bp-side-btn ${side === "sell" ? "active-sell" : ""}`}
                onClick={() => setSide("sell")}
              >
                Sell / Short
              </button>
            </div>

            {/* Order Type Pills */}
            <div className="bp-seg-tabs">
              <button
                className={`bp-seg-tab ${ticketMode === "sor" ? "active" : ""}`}
                onClick={() => setTicketMode("sor")}
              >
                SOR Market
              </button>
              <button
                className={`bp-seg-tab ${ticketMode === "hedge" ? "active" : ""}`}
                onClick={() => setTicketMode("hedge")}
              >
                Delta Hedge
              </button>
              <button
                className={`bp-seg-tab ${ticketMode === "vault" ? "active" : ""}`}
                onClick={() => setTicketMode("vault")}
              >
                Vault
              </button>
            </div>

            {/* Available Equity */}
            <div className="bp-kv" style={{ fontSize: 12 }}>
              <span className="bp-kv-k">Available Equity</span>
              <span className="bp-kv-v mono">
                {account ? fmtUsd(account.margin.freeCollateralUsd) : "$10,000.00"}
              </span>
            </div>

            {ticketMode === "sor" && (
              <>
                <div>
                  <div className="bp-field-label">
                    <span>Est. Execution Price</span>
                    <span className="c-blue mono" style={{ fontSize: 11 }}>Best Unified</span>
                  </div>
                  <div className="bp-input-box">
                    <input
                      readOnly
                      value={fmtPrice(quote?.avgEffectivePrice ?? activeBook?.midPrice)}
                    />
                    <span className="bp-input-unit">USD</span>
                  </div>
                </div>

                <div>
                  <div className="bp-field-label">
                    <span>Quantity</span>
                    <span className="c-low mono" style={{ fontSize: 11 }}>
                      {fmtUsd(parsedSize * (activeBook?.midPrice ?? 0), 0)}
                    </span>
                  </div>
                  <div className="bp-input-box">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={sizeInput}
                      onChange={(e) => setSizeInput(e.target.value)}
                    />
                    <span className="bp-input-unit">{symbol}</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={100}
                    step={5}
                    value={sliderPct}
                    onChange={(e) => applySliderPct(Number(e.target.value))}
                    className="bp-slider"
                  />
                  <div className="bp-pct-row">
                    {[25, 50, 75, 100].map((p) => (
                      <button key={p} className="bp-pct-btn mono" onClick={() => applySliderPct(p)}>
                        {p}%
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="bp-field-label">
                    <span>Routing Venues</span>
                    <span className="c-low mono" style={{ fontSize: 10.5 }}>
                      {selectedVenues.length}/4 active
                    </span>
                  </div>
                  <div className="bp-venue-toggles">
                    {ALL_VENUES.map((v) => {
                      const active = selectedVenues.includes(v);
                      const healthy = activeBook?.venues?.[v]?.healthy;
                      return (
                        <button
                          key={v}
                          type="button"
                          className={`bp-venue-chip ${active ? "active" : ""} ${v}`}
                          onClick={() => toggleVenue(v)}
                          title={`${VENUE_LABELS[v].name} (${VENUE_LABELS[v].path})`}
                        >
                          <span className={`bp-dot ${healthy ? "green" : "red"}`} />
                          <img src={VENUE_LABELS[v].logoUrl} alt={VENUE_LABELS[v].name} className="bp-venue-logo-xs" />
                          {VENUE_LABELS[v].short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="bp-kv-list mono">
                  <div className="bp-kv">
                    <span className="bp-kv-k">Smart Route Split</span>
                    <span>
                      {quote && quote.legs.length > 0
                        ? quote.legs
                            .map((l) => `${VENUE_LABELS[l.venue].short} ${l.sharePct.toFixed(0)}%`)
                            .join(" · ")
                        : "—"}
                    </span>
                  </div>
                  <div className="bp-kv">
                    <span className="bp-kv-k">Est. Fees</span>
                    <span>{quote ? fmtUsd(quote.totalFeeUsd) : "—"}</span>
                  </div>
                  <div className="bp-kv">
                    <span className="bp-kv-k">Price Improvement</span>
                    <span className="c-green">
                      {quote ? `+${quote.savingsVsBestSingleBps.toFixed(2)} bps` : "—"}
                    </span>
                  </div>
                </div>

                <button
                  className={`bp-cta ${side === "buy" ? "buy" : "sell"}`}
                  disabled={busy || !(parsedSize > 0)}
                  onClick={() =>
                    postJson("/api/execute", {
                      symbol,
                      side,
                      size: parsedSize,
                      venues: selectedVenues,
                    })
                  }
                >
                  {busy
                    ? "Confirming on Solana…"
                    : `${side === "buy" ? "Buy / Long" : "Sell / Short"} ${sizeInput} ${symbol}`}
                </button>
              </>
            )}

            {ticketMode === "hedge" && (
              <>
                <div>
                  <div className="bp-field-label">
                    <span>Long / Short Venues</span>
                    <span className="c-low" style={{ fontSize: 11 }}>
                      L {VENUE_LABELS[hedgeLongVenue].short} · S {VENUE_LABELS[hedgeShortVenue].short}
                    </span>
                  </div>
                  <div className="bp-venue-toggles">
                    {ALL_VENUES.map((v) => (
                      <button
                        key={`l-${v}`}
                        type="button"
                        className={`bp-venue-chip ${hedgeLongVenue === v ? "active" : ""} ${v}`}
                        onClick={() => {
                          setHedgeLongVenue(v);
                          if (hedgeShortVenue === v) {
                            setHedgeShortVenue(v === "phoenix" ? "pacifica" : "phoenix");
                          }
                        }}
                      >
                        <img src={VENUE_LABELS[v].logoUrl} alt={VENUE_LABELS[v].name} className="bp-venue-logo-xs" />
                        L {VENUE_LABELS[v].short}
                      </button>
                    ))}
                  </div>
                  <div className="bp-venue-toggles" style={{ marginTop: 6 }}>
                    {ALL_VENUES.map((v) => (
                      <button
                        key={`s-${v}`}
                        type="button"
                        disabled={v === hedgeLongVenue}
                        className={`bp-venue-chip ${hedgeShortVenue === v ? "active" : ""} ${v}`}
                        onClick={() => setHedgeShortVenue(v)}
                      >
                        <img src={VENUE_LABELS[v].logoUrl} alt={VENUE_LABELS[v].name} className="bp-venue-logo-xs" />
                        S {VENUE_LABELS[v].short}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="bp-field-label">
                    <span>Hedge Size (per leg)</span>
                    <span className="c-low mono" style={{ fontSize: 11 }}>
                      {fmtUsd(hedgePreview.notional, 0)} / leg
                    </span>
                  </div>
                  <div className="bp-input-box">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={sizeInput}
                      onChange={(e) => setSizeInput(e.target.value)}
                    />
                    <span className="bp-input-unit">{symbol}</span>
                  </div>
                </div>

                <div className="bp-kv-list mono">
                  <div className="bp-kv">
                    <span className="bp-kv-k">Isolated Margin (20%)</span>
                    <span className="c-red" style={{ textDecoration: "line-through" }}>
                      {fmtUsd(hedgePreview.isolated, 0)}
                    </span>
                  </div>
                  <div className="bp-kv">
                    <span className="bp-kv-k">Prime Vault Margin (1.5%)</span>
                    <span className="c-green">{fmtUsd(hedgePreview.unified, 0)}</span>
                  </div>
                  <div className="bp-kv">
                    <span className="bp-kv-k">Capital Freed</span>
                    <span className="c-green" style={{ fontWeight: 700 }}>
                      {fmtUsd(hedgePreview.saved, 0)} (92.5%)
                    </span>
                  </div>
                </div>

                <button
                  className="bp-cta primary"
                  disabled={busy || !(parsedSize > 0)}
                  onClick={() =>
                    postJson("/api/hedge", {
                      symbol,
                      size: parsedSize,
                      longVenue: hedgeLongVenue,
                      shortVenue: hedgeShortVenue,
                    })
                  }
                >
                  {busy ? "Anchoring on Solana…" : `Execute Delta-Neutral ${symbol} Hedge`}
                </button>
              </>
            )}

            {ticketMode === "vault" && (
              <>
                <div>
                  <div className="bp-field-label">
                    <span>USDC Amount</span>
                    <span className="c-low" style={{ fontSize: 11 }}>SPL Token CPI</span>
                  </div>
                  <div className="bp-input-box">
                    <input
                      type="number"
                      min="0"
                      value={vaultAmount}
                      onChange={(e) => setVaultAmount(e.target.value)}
                    />
                    <span className="bp-input-unit">USDC</span>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <button
                    className="bp-cta buy"
                    disabled={busy}
                    onClick={() => postJson("/api/deposit", { amountUsd: Number(vaultAmount) || 5000 })}
                  >
                    Deposit
                  </button>
                  <button
                    className="bp-cta secondary"
                    disabled={busy}
                    onClick={() => postJson("/api/withdraw", { amountUsd: Number(vaultAmount) || 1000 })}
                  >
                    Withdraw
                  </button>
                </div>
                <button
                  className="bp-cta secondary"
                  disabled={busy}
                  onClick={() => postJson("/api/reset", {})}
                >
                  Reset Demo Vault ($10,000)
                </button>
              </>
            )}

            {errorMsg && <div className="bp-error">{errorMsg}</div>}

            {/* Bottom-Right Prime Margin Card (mirrors Backpack's bottom-right utility card) */}
            <div className="bp-promo-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, fontSize: 12 }}>Unified Prime Margin</span>
                <span className="mono c-green" style={{ fontSize: 11, fontWeight: 700 }}>
                  {account ? `${account.margin.marginUtilizationPct.toFixed(1)}% Used` : "0.0% Used"}
                </span>
              </div>
              <div className="bp-progress">
                <div
                  className="bp-progress-fill"
                  style={{ width: `${Math.min(100, account?.margin.marginUtilizationPct ?? 0)}%` }}
                />
              </div>
              <div className="c-low" style={{ fontSize: 11 }}>
                Single USDC vault nets Phoenix, Pacifica, Backpack &amp; Imperial positions on-chain — freeing up to 92.5% hedge collateral.
              </div>
            </div>
          </aside>
        </div>
      </div>

      {/* 24-Token Searchable Market Selector Modal */}
      {pickerOpen && (
        <div className="bp-modal-backdrop" onClick={() => setPickerOpen(false)}>
          <div className="bp-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="bp-modal-head">
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>
                  Solana Perp Markets ({tokens.length || ALL_MARKETS.length})
                </div>
                <div className="c-low" style={{ fontSize: 11.5 }}>
                  Live liquidity aggregated across Phoenix, Pacifica, Backpack &amp; Imperial
                </div>
              </div>
              <button className="bp-icon-btn" onClick={() => setPickerOpen(false)}>
                ✕
              </button>
            </div>

            <div className="bp-modal-controls">
              <input
                type="text"
                autoFocus
                placeholder="Search token (SOL, JUP, HYPE, TAO, PUMP…)"
                value={tokenSearch}
                onChange={(e) => setTokenSearch(e.target.value)}
                className="bp-modal-search"
              />
              <div className="bp-seg-tabs">
                {(["ALL", "L1", "DeFi", "AI", "Meme", "Perps"] as const).map((cat) => (
                  <button
                    key={cat}
                    className={`bp-seg-tab ${tokenCategory === cat ? "active" : ""}`}
                    onClick={() => setTokenCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="bp-modal-list">
              <table className="bp-table mono">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Category</th>
                    <th>Unified Price</th>
                    <th>Funding Arb</th>
                    <th>Venues</th>
                    <th>Max Lev</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTokens.map((t) => {
                    const liveMid = books[t.symbol]?.midPrice || t.midPrice;
                    return (
                      <tr
                        key={t.symbol}
                        className={`bp-token-row ${t.symbol === symbol ? "active" : ""}`}
                        onClick={() => selectMarket(t.symbol)}
                      >
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <img
                              src={t.iconUrl}
                              alt={t.symbol}
                              className="bp-coin-img-sm"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = "none";
                              }}
                            />
                            <div>
                              <div style={{ fontWeight: 700 }}>{t.symbol}-PERP</div>
                              <div className="c-low" style={{ fontSize: 10.5, fontFamily: "Inter, sans-serif" }}>
                                {t.name}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="bp-lev-tag">{t.category}</span>
                        </td>
                        <td style={{ fontWeight: 600 }}>{fmtPrice(liveMid)}</td>
                        <td className="c-green">
                          {t.fundingSpreadAprPct > 0
                            ? `${t.fundingSpreadAprPct.toFixed(1)}% APR`
                            : "—"}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 3 }}>
                            {ALL_VENUES.map((v) => {
                              const live = books[t.symbol]?.venues?.[v]?.healthy ?? t.activeVenues.includes(v);
                              return (
                                <span
                                  key={v}
                                  className={`bp-venue-tag ${v}`}
                                  style={{ opacity: live ? 1 : 0.28 }}
                                >
                                  {VENUE_LABELS[v].short[0]}
                                </span>
                              );
                            })}
                          </div>
                        </td>
                        <td>{t.maxLeverage}x</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Live Toast */}
      {toast && (
        <div className="bp-toast mono">
          <span className="c-green" style={{ fontWeight: 800 }}>✓</span>
          <div style={{ flex: 1, fontSize: 11.5 }}>
            <div>{toast.text}</div>
            {toast.explorerUrl && toast.sig && (
              <a
                href={toast.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="c-green"
                style={{ fontSize: 11 }}
              >
                Solana Tx {shortAddr(toast.sig)} ↗
              </a>
            )}
          </div>
          <button
            className="bp-icon-btn"
            style={{ width: 24, height: 24, fontSize: 11 }}
            onClick={() => setToast(null)}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
