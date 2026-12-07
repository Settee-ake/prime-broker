import { useEffect, useMemo, useState } from "react";
import { PriceChart } from "./PriceChart";
import { usePrimeAuth } from "./PrivyAuth";
import type {
  CandlePoint,
  FundingArbOpportunity,
  MarketSymbol,
  PrimeAccountState,
  RoutePlan,
  Side,
  StressTestResult,
  UnifiedBook,
  VenueId,
} from "./types";

const MARKETS: MarketSymbol[] = [
  "SOL",
  "BTC",
  "ETH",
  "HYPE",
  "SUI",
  "AAVE",
  "DOGE",
  "XRP",
];

const DEFAULT_SIZES: Record<MarketSymbol, number> = {
  SOL: 100,
  BTC: 0.25,
  ETH: 5,
  HYPE: 50,
  SUI: 1000,
  AAVE: 10,
  DOGE: 10000,
  XRP: 1000,
};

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
  const [centerTab, setCenterTab] = useState<"chart" | "funding" | "stress" | "info">("chart");
  const [bookTab, setBookTab] = useState<"book" | "venues">("book");
  const [drawerTab, setDrawerTab] = useState<"positions" | "balances" | "history" | "pda">("positions");
  const [ticketMode, setTicketMode] = useState<"sor" | "hedge" | "vault">("sor");

  const [side, setSide] = useState<Side>("buy");
  const [sizeInput, setSizeInput] = useState<string>("100");
  const [sliderPct, setSliderPct] = useState<number>(25);
  const [hedgeLongVenue, setHedgeLongVenue] = useState<VenueId>("phoenix");
  const [vaultAmount, setVaultAmount] = useState<string>("5000");

  const [quote, setQuote] = useState<RoutePlan | null>(null);
  const [fundingOpps, setFundingOpps] = useState<FundingArbOpportunity[]>([]);
  const [shockPct, setShockPct] = useState<number>(25);
  const [stressResult, setStressResult] = useState<StressTestResult | null>(null);
  const [toast, setToast] = useState<{ text: string; explorerUrl?: string; sig?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const activeOwner = auth.walletAddress ?? undefined;
  const activeBook = books[symbol] ?? null;
  const parsedSize = Number(sizeInput) || 0;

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
    fetch(`/api/quote?symbol=${symbol}&side=${side}&size=${parsedSize}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setQuote(d))
      .catch(() => {});
    return () => ctrl.abort();
  }, [symbol, side, parsedSize, activeBook?.updatedAt]);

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
    const rawAsks = (activeBook?.asks ?? []).slice(0, 10);
    const rawBids = (activeBook?.bids ?? []).slice(0, 10);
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
      (p) => Math.abs(p.phoenixBase) > 1e-6 || Math.abs(p.pacificaBase) > 1e-6
    );
  }, [account]);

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
            {MARKETS.map((m) => {
              const mid = books[m]?.midPrice;
              return (
                <button
                  key={m}
                  className={`bp-mkt-pill ${symbol === m ? "active" : ""}`}
                  onClick={() => {
                    setSymbol(m);
                    setSizeInput(String(DEFAULT_SIZES[m]));
                  }}
                >
                  <span>{m}</span>
                  {mid && mid > 0 ? (
                    <span className="bp-mkt-pill-px mono">
                      ${mid >= 1000 ? Math.round(mid).toLocaleString() : fmtPrice(mid)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="bp-topbar-right">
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

        {/* Main Workspace: Left (Ticker + Chart/Book + Bottom Drawer) | Right (Ticket) */}
        <div className="bp-workspace">
          <div className="bp-left-col">
            {/* Market Stats Ribbon */}
            <div className="bp-card bp-ticker-card">
              <div className="bp-ticker-pair">
                <div className="bp-coin-badge">{symbol.slice(0, 3)}</div>
                <div>
                  <span className="bp-pair-title">{symbol}</span>
                  <span className="bp-pair-sub">-PERP</span>
                </div>
                <span className="bp-lev-tag">10x</span>
              </div>

              <div className="bp-ticker-stats">
                <div className="bp-stat">
                  <span className="bp-stat-big mono c-green">
                    {fmtPrice(activeBook?.midPrice)}
                  </span>
                  <span className="bp-stat-label mono">
                    Unified Mid
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">Unified Spread</span>
                  <span className="bp-stat-val mono">
                    {activeBook ? `${activeBook.spreadBps.toFixed(2)} bps` : "—"}
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">1H Funding Arb</span>
                  <span className="bp-stat-val mono c-green">
                    {currentFunding
                      ? `${currentFunding.spreadAprPct.toFixed(1)}% APR`
                      : "—"}
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">Phoenix L1 CPI</span>
                  <span className="bp-stat-val mono" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span className={`bp-dot ${activeBook?.venues.phoenix.healthy ? "green" : "red"}`} />
                    {activeBook?.venues.phoenix.latencyMs ?? 0}ms
                  </span>
                </div>
                <div className="bp-stat">
                  <span className="bp-stat-label">Pacifica CLOB</span>
                  <span className="bp-stat-val mono" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span className={`bp-dot ${activeBook?.venues.pacifica.healthy ? "green" : "red"}`} />
                    {activeBook?.venues.pacifica.latencyMs ?? 0}ms
                  </span>
                </div>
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
                          size: DEFAULT_SIZES[symbol],
                          longVenue: "phoenix",
                        });
                      }}
                    >
                      + 1-Click {symbol} Hedge (92.5% Margin Saved)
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
                          Capture Phoenix vs. Pacifica funding spreads with 13.3× Prime Vault capital efficiency.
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
                          const canDeploy = MARKETS.includes(o.symbol as MarketSymbol);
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
                                        size: DEFAULT_SIZES[sym],
                                        longVenue: o.longVenue,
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
                    PHX + PAC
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
                      {asksView.map((lv, idx) => (
                        <div
                          key={`a-${idx}-${lv.price}`}
                          className="bp-book-row"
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
                            <span className={`bp-venue-tag ${lv.venue}`}>
                              {lv.venue === "phoenix" ? "P" : "C"}
                            </span>
                          </span>
                          <span>{fmtSize(lv.size)}</span>
                          <span className="c-muted">{fmtSize(lv.cum)}</span>
                        </div>
                      ))}
                    </div>

                    <div className="bp-book-mid mono">
                      <span style={{ fontSize: 15, fontWeight: 700 }} className="c-green">
                        {fmtPrice(activeBook?.midPrice)}
                      </span>
                      <span className="c-low" style={{ fontSize: 11 }}>
                        {activeBook ? `${activeBook.spreadBps.toFixed(2)} bps` : "—"}
                      </span>
                    </div>

                    <div className="bp-book-rows mono">
                      {bidsView.map((lv, idx) => (
                        <div
                          key={`b-${idx}-${lv.price}`}
                          className="bp-book-row"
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
                            <span className={`bp-venue-tag ${lv.venue}`}>
                              {lv.venue === "phoenix" ? "P" : "C"}
                            </span>
                          </span>
                          <span>{fmtSize(lv.size)}</span>
                          <span className="c-muted">{fmtSize(lv.cum)}</span>
                        </div>
                      ))}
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
                  <div className="bp-panel-body mono" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div className="bp-kv-list">
                      <div style={{ fontWeight: 700, marginBottom: 4 }} className="c-yellow">
                        Phoenix Perps (Solana L1)
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Best Bid / Ask</span>
                        <span>
                          {fmtPrice(activeBook?.venues.phoenix.bestBid)} / {fmtPrice(activeBook?.venues.phoenix.bestAsk)}
                        </span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Taker Fee</span>
                        <span>3.5 bps</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Execution</span>
                        <span>Pinocchio CPI</span>
                      </div>
                    </div>
                    <div className="bp-kv-list">
                      <div style={{ fontWeight: 700, marginBottom: 4 }} className="c-blue">
                        Pacifica CLOB (Omnibus)
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Best Bid / Ask</span>
                        <span>
                          {fmtPrice(activeBook?.venues.pacifica.bestBid)} / {fmtPrice(activeBook?.venues.pacifica.bestAsk)}
                        </span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Taker Fee</span>
                        <span>4.0 bps</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Execution</span>
                        <span>Ed25519 Attested</span>
                      </div>
                    </div>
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
                          <th>Phoenix L1</th>
                          <th>Pacifica</th>
                          <th>Net Delta</th>
                          <th>Mark</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {openPositions.map((p) => {
                          const net = p.phoenixBase + p.pacificaBase;
                          return (
                            <tr key={p.symbol}>
                              <td style={{ fontWeight: 700 }}>{p.symbol}-PERP</td>
                              <td className={p.phoenixBase >= 0 ? "c-green" : "c-red"}>
                                {p.phoenixBase >= 0 ? "+" : ""}{p.phoenixBase.toFixed(2)}
                              </td>
                              <td className={p.pacificaBase >= 0 ? "c-green" : "c-red"}>
                                {p.pacificaBase >= 0 ? "+" : ""}{p.pacificaBase.toFixed(2)}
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

                <div className="bp-kv-list mono">
                  <div className="bp-kv">
                    <span className="bp-kv-k">Smart Route Split</span>
                    <span>
                      {quote && quote.legs.length > 0
                        ? quote.legs
                            .map((l) => `${l.venue === "phoenix" ? "PHX" : "PAC"} ${l.sharePct.toFixed(0)}%`)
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
                  onClick={() => postJson("/api/execute", { symbol, side, size: parsedSize })}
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
                    <span>Long Leg Venue</span>
                    <span className="c-low" style={{ fontSize: 11 }}>Short leg auto-offset</span>
                  </div>
                  <div className="bp-side-switch">
                    <button
                      className={`bp-side-btn ${hedgeLongVenue === "phoenix" ? "active-buy" : ""}`}
                      style={{ height: 32, fontSize: 12 }}
                      onClick={() => setHedgeLongVenue("phoenix")}
                    >
                      Long Phoenix
                    </button>
                    <button
                      className={`bp-side-btn ${hedgeLongVenue === "pacifica" ? "active-buy" : ""}`}
                      style={{ height: 32, fontSize: 12 }}
                      onClick={() => setHedgeLongVenue("pacifica")}
                    >
                      Long Pacifica
                    </button>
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
                Single USDC vault nets Phoenix L1 &amp; Pacifica positions on-chain — freeing up to 92.5% hedge collateral.
              </div>
            </div>
          </aside>
        </div>
      </div>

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
