import { useEffect, useMemo, useState } from "react";

import PriceChart from "./PriceChart";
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

const PRESET_SIZES: Record<MarketSymbol, number[]> = {
  SOL: [10, 100, 500, 1500],
  BTC: [0.05, 0.25, 1, 5],
  ETH: [0.5, 5, 25, 100],
  HYPE: [25, 100, 500, 2000],
  SUI: [500, 2500, 10000, 25000],
  AAVE: [5, 25, 100, 300],
  DOGE: [5000, 25000, 100000, 250000],
  XRP: [500, 2500, 10000, 50000],
};

function shortAddr(addr: string | undefined | null) {
  if (!addr || addr.length < 12) return addr ?? "—";
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function fmtUsd(n: number, decimals = 2) {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtPrice(n: number) {
  if (n < 1) return fmtUsd(n, 4);
  if (n < 10) return fmtUsd(n, 3);
  return fmtUsd(n, 2);
}

export default function App() {
  const auth = usePrimeAuth();

  const [symbol, setSymbol] = useState<MarketSymbol>("SOL");
  const [books, setBooks] = useState<Partial<Record<MarketSymbol, UnifiedBook>>>({});
  const [account, setAccount] = useState<PrimeAccountState | null>(null);
  const [bookFilter, setBookFilter] = useState<"all" | VenueId>("all");

  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [interval, setIntervalIv] = useState<"1m" | "5m" | "15m" | "1h">("5m");

  const [ticketTab, setTicketTab] = useState<
    "sor" | "funding" | "hedge" | "stress"
  >("sor");
  const [side, setSide] = useState<Side>("buy");
  const [sizeInput, setSizeInput] = useState<string>("100");
  const [hedgeLongVenue, setHedgeLongVenue] = useState<VenueId>("phoenix");
  const [quote, setQuote] = useState<RoutePlan | null>(null);
  const [fundingOpps, setFundingOpps] = useState<FundingArbOpportunity[]>([]);
  const [shockPct, setShockPct] = useState<number>(20);
  const [stressResult, setStressResult] = useState<StressTestResult | null>(null);
  const [showQuickstart, setShowQuickstart] = useState<boolean>(true);
  const [toast, setToast] = useState<{
    text: string;
    explorerUrl?: string;
    sig?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const activeOwner = auth.walletAddress ?? undefined;

  const activeBook = books[symbol] ?? null;
  const parsedSize = Number(sizeInput) || 0;

  // Initial fetch + live WebSocket stream
  useEffect(() => {
    let alive = true;
    const loadInitial = async () => {
      try {
        const ownerQs = activeOwner ? `?owner=${encodeURIComponent(activeOwner)}` : "";
        const [bookRes, acctRes] = await Promise.all([
          fetch(`/api/book?symbol=${symbol}`),
          fetch(`/api/account${ownerQs}`),
        ]);
        if (bookRes.ok && alive) {
          const b = (await bookRes.json()) as UnifiedBook;
          setBooks((prev) => ({ ...prev, [symbol]: b }));
        }
        if (acctRes.ok && alive) {
          setAccount((await acctRes.json()) as PrimeAccountState);
        }
      } catch {
        // WS will retry
      }
    };
    loadInitial();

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
          if (!activeOwner) {
            setAccount(msg.account);
          }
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

  // Re-fetch account whenever signed-in wallet changes
  useEffect(() => {
    const ownerQs = activeOwner ? `?owner=${encodeURIComponent(activeOwner)}` : "";
    fetch(`/api/account${ownerQs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => a && setAccount(a))
      .catch(() => {});
  }, [activeOwner]);

  // Fetch on-demand book when switching markets
  useEffect(() => {
    if (books[symbol]) return;
    fetch(`/api/book?symbol=${symbol}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setBooks((prev) => ({ ...prev, [symbol]: b })))
      .catch(() => {});
  }, [symbol]);

  // Live kline candles for the active market + timeframe
  useEffect(() => {
    let alive = true;
    const loadKlines = () => {
      fetch(`/api/klines?symbol=${symbol}&interval=${interval}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (alive && d?.candles) setCandles(d.candles);
        })
        .catch(() => {});
    };
    loadKlines();
    const t = setInterval(loadKlines, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [symbol, interval]);

  // Poll live Phoenix + Pacifica funding-rate arbitrage scanner
  useEffect(() => {
    let alive = true;
    const loadFunding = async () => {
      try {
        const res = await fetch("/api/funding");
        if (res.ok && alive) {
          const data = (await res.json()) as {
            opportunities: FundingArbOpportunity[];
          };
          setFundingOpps(data.opportunities ?? []);
        }
      } catch {
        // ignore transient errors
      }
    };
    loadFunding();
    const timer = setInterval(loadFunding, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // Re-quote SOR whenever market, side, size, or book updates
  useEffect(() => {
    if (!(parsedSize > 0)) {
      setQuote(null);
      return;
    }
    const ctrl = new AbortController();
    fetch(`/api/quote?symbol=${symbol}&side=${side}&size=${parsedSize}`, {
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((q) => q && setQuote(q))
      .catch(() => {});
    return () => ctrl.abort();
  }, [symbol, side, parsedSize, activeBook?.updatedAt]);

  // Recompute Liquidation Stress Test when tab is active or shock slider moves
  useEffect(() => {
    if (ticketTab !== "stress") return;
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
  }, [ticketTab, shockPct, account?.margin.grossNotionalUsd]);

  const displayedAsks = useMemo(() => {
    if (!activeBook) return [];
    const list = activeBook.asks.filter(
      (l) => bookFilter === "all" || l.venue === bookFilter
    );
    return list.slice(0, 12).reverse();
  }, [activeBook, bookFilter]);

  const displayedBids = useMemo(() => {
    if (!activeBook) return [];
    const list = activeBook.bids.filter(
      (l) => bookFilter === "all" || l.venue === bookFilter
    );
    return list.slice(0, 12);
  }, [activeBook, bookFilter]);

  const maxDepth = useMemo(() => {
    const all = [...displayedAsks, ...displayedBids];
    return Math.max(1, ...all.map((l) => l.size));
  }, [displayedAsks, displayedBids]);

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
          setTimeout(() => setToast(null), 6500);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  const phoenixShare =
    quote?.legs.find((l) => l.venue === "phoenix")?.sharePct ?? 0;
  const pacificaShare =
    quote?.legs.find((l) => l.venue === "pacifica")?.sharePct ?? 0;

  const hedgeNotionalPerLeg = parsedSize * (activeBook?.midPrice ?? 0);
  const hedgeIsolatedIm = hedgeNotionalPerLeg * 2 * 0.1;
  const hedgeUnifiedIm = hedgeNotionalPerLeg * 0.015;
  const hedgeSavedUsd = Math.max(0, hedgeIsolatedIm - hedgeUnifiedIm);

  const openPositions = useMemo(() => {
    if (!account) return [];
    return MARKETS.filter((m) => {
      const p = account.positions[m];
      return p && (Math.abs(p.phoenixBase) > 1e-6 || Math.abs(p.pacificaBase) > 1e-6);
    });
  }, [account]);

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand">
            <span className="brand-dot" />
            <span>SOLANA PRIME</span>
          </div>
          <div className="market-tabs">
            {MARKETS.map((m) => {
              const mid = books[m]?.midPrice;
              return (
                <button
                  key={m}
                  className={`market-tab ${symbol === m ? "active" : ""}`}
                  onClick={() => {
                    setSymbol(m);
                    setSizeInput(String(PRESET_SIZES[m][1]));
                  }}
                >
                  {m}
                  {mid && mid > 0 ? (
                    <span className="market-tab-price mono">
                      ${mid >= 1000 ? Math.round(mid).toLocaleString() : fmtPrice(mid)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="ticker-stats mono">
          <div className="stat-item">
            <span className="stat-label">Unified Mid</span>
            <span className="stat-val">
              {activeBook ? `$${fmtPrice(activeBook.midPrice)}` : "—"}
            </span>
          </div>
          <div className="stat-item">
            <span className="stat-label">Best Spread</span>
            <span className="stat-val">
              {activeBook ? `${activeBook.spreadBps.toFixed(2)} bps` : "—"}
            </span>
          </div>
          <div className="stat-item">
            <span className="stat-label">Arb Edge</span>
            <span
              className={`stat-val ${
                (activeBook?.arbEdgeBps ?? -1) > 0 ? "text-green" : "text-muted"
              }`}
            >
              {activeBook ? `${activeBook.arbEdgeBps.toFixed(2)} bps` : "—"}
            </span>
          </div>
        </div>

        <div className="venue-status-row">
          <span className="badge badge-phoenix">
            <span
              className={`dot ${
                activeBook?.venues.phoenix.healthy ? "dot-ok" : "dot-err"
              }`}
            />
            PHX CPI{" "}
            {activeBook?.venues.phoenix.latencyMs
              ? `${activeBook.venues.phoenix.latencyMs}ms`
              : ""}
          </span>
          <span className="badge badge-pacifica">
            <span
              className={`dot ${
                activeBook?.venues.pacifica.healthy ? "dot-ok" : "dot-err"
              }`}
            />
            PAC{" "}
            {activeBook?.venues.pacifica.latencyMs
              ? `${activeBook.venues.pacifica.latencyMs}ms`
              : ""}
          </span>
          <span className="badge badge-green">
            <span
              className={`dot ${
                account?.solanaConnected ? "dot-ok" : "dot-err"
              }`}
            />
            {account?.solanaConnected
              ? `Solana ${account.solanaCluster === "custom" ? "Localnet" : account.solanaCluster}`
              : wsConnected
              ? "Live"
              : "Connecting"}
          </span>

          {auth.authenticated ? (
            <button
              className="btn-secondary mono"
              onClick={() => auth.logout()}
              title="Click to sign out"
            >
              {auth.userLabel ?? shortAddr(auth.walletAddress)} · Sign Out
            </button>
          ) : (
            <button
              className="btn-primary"
              style={{ padding: "6px 12px", fontSize: 12 }}
              onClick={() => auth.login()}
            >
              {auth.privyConfigured ? "Sign In with Privy" : "Sign In / Wallet"}
            </button>
          )}
        </div>
      </header>

      {/* Consumer 1-Click Quick-Start Bar */}
      {showQuickstart && (
        <div className="quickstart-bar">
          <div>
            <strong>1-Click Prime Broker Demo:</strong> Unified Solana margin
            across Phoenix L1 CPI &amp; Pacifica with 92.5% hedge capital
            savings.
          </div>
          <div className="quickstart-actions">
            <button
              className="pill-btn active"
              disabled={busy}
              onClick={() => {
                setSymbol("SOL");
                setTicketTab("hedge");
                postJson("/api/hedge", {
                  symbol: "SOL",
                  size: 250,
                  longVenue: "phoenix",
                });
              }}
            >
              1. Hedge 250 SOL (Save 92.5% Margin)
            </button>
            <button
              className="pill-btn"
              onClick={() => setTicketTab("funding")}
            >
              2. Scan Live Funding Yield
            </button>
            <button
              className="pill-btn"
              onClick={() => {
                setShockPct(25);
                setTicketTab("stress");
              }}
            >
              3. Stress-Test +25% Shock
            </button>
            <button
              className="pill-btn"
              onClick={() => setShowQuickstart(false)}
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main 3-Column Workspace */}
      <main className="main-grid">
        {/* Column 1: Consolidated L2 Order Book */}
        <section className="panel">
          <div className="panel-header">
            <span className="panel-title">Consolidated L2 Book ({symbol})</span>
            <div className="filter-pills">
              {(["all", "phoenix", "pacifica"] as const).map((f) => (
                <button
                  key={f}
                  className={`pill-btn ${bookFilter === f ? "active" : ""}`}
                  onClick={() => setBookFilter(f)}
                >
                  {f === "all" ? "All" : f === "phoenix" ? "PHX" : "PAC"}
                </button>
              ))}
            </div>
          </div>

          <div className="book-header mono">
            <span>Venue</span>
            <span className="text-right">Price</span>
            <span className="text-right">Eff. Price</span>
            <span className="text-right">Size ({symbol})</span>
          </div>

          <div className="mono">
            {displayedAsks.map((lv, i) => (
              <div className="book-row" key={`a-${lv.venue}-${lv.price}-${i}`}>
                <div
                  className="book-depth-bar depth-ask"
                  style={{ width: `${(lv.size / maxDepth) * 100}%` }}
                />
                <span
                  className={`venue-tag ${
                    lv.venue === "phoenix" ? "tag-phoenix" : "tag-pacifica"
                  }`}
                >
                  {lv.venue === "phoenix" ? "PHX" : "PAC"}
                </span>
                <span className="text-right text-red">{fmtPrice(lv.price)}</span>
                <span className="text-right text-muted">
                  {fmtPrice(lv.effectivePrice)}
                </span>
                <span className="text-right">{lv.size.toFixed(2)}</span>
              </div>
            ))}
          </div>

          <div className="spread-bar mono">
            <span>
              Mid:{" "}
              <strong>
                {activeBook ? `$${fmtPrice(activeBook.midPrice)}` : "—"}
              </strong>
            </span>
            <span className="text-muted">PHX 3.5bps · PAC 4.0bps</span>
          </div>

          <div className="mono">
            {displayedBids.map((lv, i) => (
              <div className="book-row" key={`b-${lv.venue}-${lv.price}-${i}`}>
                <div
                  className="book-depth-bar depth-bid"
                  style={{ width: `${(lv.size / maxDepth) * 100}%` }}
                />
                <span
                  className={`venue-tag ${
                    lv.venue === "phoenix" ? "tag-phoenix" : "tag-pacifica"
                  }`}
                >
                  {lv.venue === "phoenix" ? "PHX" : "PAC"}
                </span>
                <span className="text-right text-green">
                  {fmtPrice(lv.price)}
                </span>
                <span className="text-right text-muted">
                  {fmtPrice(lv.effectivePrice)}
                </span>
                <span className="text-right">{lv.size.toFixed(2)}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Column 2: Live Price Chart + Trade / Earn / Hedge / Stress-Test */}
        <section className="panel">
          <div className="panel-body" style={{ paddingBottom: 0 }}>
            <PriceChart
              symbol={symbol}
              candles={candles}
              interval={interval}
              onIntervalChange={setIntervalIv}
              liveMid={activeBook?.midPrice}
            />
          </div>

          <div className="tabs-row">
            <button
              className={`tab-btn ${ticketTab === "sor" ? "active" : ""}`}
              onClick={() => setTicketTab("sor")}
            >
              Trade (SOR)
            </button>
            <button
              className={`tab-btn ${ticketTab === "funding" ? "active" : ""}`}
              onClick={() => setTicketTab("funding")}
            >
              Earn Yield {fundingOpps.length > 0 ? `(${fundingOpps.length})` : ""}
            </button>
            <button
              className={`tab-btn ${ticketTab === "hedge" ? "active" : ""}`}
              onClick={() => setTicketTab("hedge")}
            >
              Delta Hedge
            </button>
            <button
              className={`tab-btn ${ticketTab === "stress" ? "active" : ""}`}
              onClick={() => setTicketTab("stress")}
            >
              Stress Test
            </button>
          </div>

          <div className="panel-body">
            {(errorMsg || auth.error) && (
              <div className="error-banner">{errorMsg ?? auth.error}</div>
            )}

            {ticketTab === "sor" ? (
              <>
                <div className="side-toggle">
                  <button
                    className={`side-btn ${side === "buy" ? "buy-active" : ""}`}
                    onClick={() => setSide("buy")}
                  >
                    BUY / LONG {symbol}
                  </button>
                  <button
                    className={`side-btn ${
                      side === "sell" ? "sell-active" : ""
                    }`}
                    onClick={() => setSide("sell")}
                  >
                    SELL / SHORT {symbol}
                  </button>
                </div>

                <div className="input-group">
                  <label className="stat-label">Order Size ({symbol})</label>
                  <div className="input-row mono">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={sizeInput}
                      onChange={(e) => setSizeInput(e.target.value)}
                    />
                    <span className="text-muted">
                      ≈ ${fmtUsd(parsedSize * (activeBook?.midPrice ?? 0))}
                    </span>
                  </div>
                  <div className="presets mono">
                    {PRESET_SIZES[symbol].map((sz) => (
                      <button
                        key={sz}
                        className="preset-btn"
                        onClick={() => setSizeInput(String(sz))}
                      >
                        {sz} {symbol}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="card">
                  <div className="kv-row">
                    <span className="stat-label">Optimal Venue Split</span>
                    <span className="mono">
                      <span style={{ color: "#d8b4fe" }}>
                        Phoenix {phoenixShare.toFixed(0)}%
                      </span>{" "}
                      /{" "}
                      <span style={{ color: "#67e8f9" }}>
                        Pacifica {pacificaShare.toFixed(0)}%
                      </span>
                    </span>
                  </div>
                  <div className="split-bar">
                    <div
                      className="split-phoenix"
                      style={{ width: `${phoenixShare}%` }}
                    />
                    <div
                      className="split-pacifica"
                      style={{ width: `${pacificaShare}%` }}
                    />
                  </div>
                  <div className="kv-row mono">
                    <span className="text-muted">All-in Effective Price</span>
                    <strong>
                      {quote ? `$${fmtPrice(quote.avgEffectivePrice)}` : "—"}
                    </strong>
                  </div>
                  <div className="kv-row mono">
                    <span className="text-muted">Impact + Fee / Total Fees</span>
                    <span>
                      {quote
                        ? `${quote.slippageBps.toFixed(2)} bps ($${fmtUsd(
                            quote.totalFeeUsd
                          )})`
                        : "—"}
                    </span>
                  </div>
                  {quote && quote.savingsVsBestSingleUsd > 0 && (
                    <div className="kv-row mono text-green">
                      <span>SOR Savings vs Single Venue</span>
                      <strong>
                        +{quote.savingsVsBestSingleBps.toFixed(2)} bps ($
                        {fmtUsd(quote.savingsVsBestSingleUsd)})
                      </strong>
                    </div>
                  )}
                </div>

                <button
                  className="btn-primary"
                  disabled={busy || !quote || quote.filledSize <= 0}
                  onClick={() =>
                    postJson("/api/execute", {
                      symbol,
                      side,
                      size: parsedSize,
                    })
                  }
                >
                  {busy
                    ? "Executing on Solana..."
                    : `Execute Best-Price ${side.toUpperCase()} (${parsedSize} ${symbol})`}
                </button>
              </>
            ) : ticketTab === "funding" ? (
              <div className="card">
                <div className="kv-row" style={{ marginBottom: 8 }}>
                  <span className="stat-label">
                    1-Click Delta-Neutral Funding Yield (13.3x Unified Margin ROE)
                  </span>
                  <span className="badge badge-green">Live Mainnet Rates</span>
                </div>
                {fundingOpps.length > 0 ? (
                  <table className="pos-table mono">
                    <thead>
                      <tr>
                        <th>Mkt</th>
                        <th className="text-right">PHX APR</th>
                        <th className="text-right">PAC APR</th>
                        <th className="text-right">Spread</th>
                        <th className="text-right">Iso ROE</th>
                        <th className="text-right">Prime ROE</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fundingOpps.map((op) => {
                        const sym = op.symbol as MarketSymbol;
                        const defaultSize = PRESET_SIZES[sym]?.[1] ?? 10;
                        return (
                          <tr key={op.symbol}>
                            <td>
                              <strong>{op.symbol}</strong>
                              <div style={{ fontSize: 10, color: "#94a3b8" }}>
                                L:{op.longVenue === "phoenix" ? "PHX" : "PAC"}{" "}
                                S:{op.shortVenue === "phoenix" ? "PHX" : "PAC"}
                              </div>
                            </td>
                            <td className="text-right">
                              {op.phoenixAprPct >= 0 ? "+" : ""}
                              {op.phoenixAprPct.toFixed(1)}%
                            </td>
                            <td className="text-right">
                              {op.pacificaAprPct >= 0 ? "+" : ""}
                              {op.pacificaAprPct.toFixed(1)}%
                            </td>
                            <td className="text-right text-green">
                              <strong>{op.spreadAprPct.toFixed(1)}%</strong>
                            </td>
                            <td className="text-right text-muted">
                              {op.isolatedRoeAprPct.toFixed(0)}%
                            </td>
                            <td className="text-right text-green">
                              <strong>
                                {op.unifiedPrimeRoeAprPct.toFixed(0)}%
                              </strong>
                            </td>
                            <td className="text-right">
                              <button
                                className="pill-btn active"
                                disabled={busy}
                                onClick={() => {
                                  setSymbol(sym);
                                  setHedgeLongVenue(op.longVenue);
                                  postJson("/api/hedge", {
                                    symbol: sym,
                                    size: defaultSize,
                                    longVenue: op.longVenue,
                                  });
                                }}
                              >
                                Deploy
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="text-muted mono" style={{ fontSize: 12 }}>
                    Scanning live Phoenix &amp; Pacifica funding rates...
                  </div>
                )}
              </div>
            ) : ticketTab === "hedge" ? (
              <>
                <div className="card">
                  <div className="stat-label">
                    Cross-Venue Delta-Neutral Hedge Direction
                  </div>
                  <div className="side-toggle">
                    <button
                      className={`side-btn ${
                        hedgeLongVenue === "phoenix" ? "buy-active" : ""
                      }`}
                      onClick={() => setHedgeLongVenue("phoenix")}
                    >
                      Long PHX / Short PAC
                    </button>
                    <button
                      className={`side-btn ${
                        hedgeLongVenue === "pacifica" ? "buy-active" : ""
                      }`}
                      onClick={() => setHedgeLongVenue("pacifica")}
                    >
                      Long PAC / Short PHX
                    </button>
                  </div>
                </div>

                <div className="input-group">
                  <label className="stat-label">
                    Per-Leg Hedge Size ({symbol})
                  </label>
                  <div className="input-row mono">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={sizeInput}
                      onChange={(e) => setSizeInput(e.target.value)}
                    />
                    <span className="text-muted">
                      Gross ≈ ${fmtUsd(hedgeNotionalPerLeg * 2)}
                    </span>
                  </div>
                </div>

                <div className="savings-box">
                  <div className="kv-row mono">
                    <span className="text-muted">
                      Isolated Venues Margin (10% × 2 legs)
                    </span>
                    <span className="text-red">${fmtUsd(hedgeIsolatedIm)}</span>
                  </div>
                  <div className="kv-row mono">
                    <span className="text-muted">
                      Prime Vault Net-Delta Margin (1.5% basis)
                    </span>
                    <strong className="text-green">
                      ${fmtUsd(hedgeUnifiedIm)}
                    </strong>
                  </div>
                  <div className="kv-row mono" style={{ marginTop: 4 }}>
                    <strong>Capital Saved via Unified Netting</strong>
                    <strong className="text-green">
                      ${fmtUsd(hedgeSavedUsd)} (92.5%)
                    </strong>
                  </div>
                </div>

                <button
                  className="btn-primary"
                  disabled={busy || !(parsedSize > 0)}
                  onClick={() =>
                    postJson("/api/hedge", {
                      symbol,
                      size: parsedSize,
                      longVenue: hedgeLongVenue,
                    })
                  }
                >
                  {busy
                    ? "Executing Cross-Venue Hedge..."
                    : `Execute Delta-Neutral Hedge (${parsedSize} ${symbol} / leg)`}
                </button>
              </>
            ) : (
              <div className="card mono">
                <div className="kv-row">
                  <span className="stat-label">
                    Liquidation Stress-Test Simulator
                  </span>
                  <strong
                    className={shockPct >= 0 ? "text-green" : "text-red"}
                  >
                    Market Shock: {shockPct >= 0 ? "+" : ""}
                    {shockPct}%
                  </strong>
                </div>
                <input
                  type="range"
                  min={-35}
                  max={35}
                  step={1}
                  value={shockPct}
                  onChange={(e) => setShockPct(Number(e.target.value))}
                  className="shock-slider"
                />
                <div
                  className="kv-row text-muted"
                  style={{ fontSize: 10, marginBottom: 6 }}
                >
                  <span>-35% Crash</span>
                  <span>0%</span>
                  <span>+35% Pump</span>
                </div>

                {openPositions.length === 0 ? (
                  <div className="text-muted" style={{ fontSize: 12 }}>
                    Open a Delta Hedge first (e.g. 500 SOL Long PHX / Short PAC)
                    to watch Isolated Venues liquidate on a ±20% move while
                    Prime Vault survives with 0 liquidation!
                  </div>
                ) : stressResult ? (
                  <div className="stress-grid">
                    <div
                      className={`stress-card ${
                        stressResult.isolated.anyLiquidated ? "danger" : "safe"
                      }`}
                    >
                      <div className="stat-label">Isolated Venues (No Prime)</div>
                      <div style={{ fontSize: 14, fontWeight: 700, margin: "4px 0" }}>
                        {stressResult.isolated.anyLiquidated ? (
                          <span className="text-red">LIQUIDATED!</span>
                        ) : (
                          <span className="text-green">Survived</span>
                        )}
                      </div>
                      <div className="kv-row" style={{ fontSize: 11 }}>
                        <span className="text-muted">Phoenix Eq</span>
                        <span
                          className={
                            stressResult.isolated.phoenixLiquidated
                              ? "text-red"
                              : ""
                          }
                        >
                          ${fmtUsd(stressResult.isolated.phoenixEquityUsd, 0)}
                        </span>
                      </div>
                      <div className="kv-row" style={{ fontSize: 11 }}>
                        <span className="text-muted">Pacifica Eq</span>
                        <span
                          className={
                            stressResult.isolated.pacificaLiquidated
                              ? "text-red"
                              : ""
                          }
                        >
                          ${fmtUsd(stressResult.isolated.pacificaEquityUsd, 0)}
                        </span>
                      </div>
                    </div>

                    <div
                      className={`stress-card ${
                        stressResult.unified.liquidated ? "danger" : "safe"
                      }`}
                    >
                      <div className="stat-label">Solana Prime Vault</div>
                      <div style={{ fontSize: 14, fontWeight: 700, margin: "4px 0" }}>
                        {stressResult.unified.liquidated ? (
                          <span className="text-red">LIQUIDATED</span>
                        ) : (
                          <span className="text-green">PROTECTED ✓</span>
                        )}
                      </div>
                      <div className="kv-row" style={{ fontSize: 11 }}>
                        <span className="text-muted">Net Equity</span>
                        <strong>
                          ${fmtUsd(stressResult.unified.equityUsd, 0)}
                        </strong>
                      </div>
                      <div className="kv-row" style={{ fontSize: 11 }}>
                        <span className="text-muted">Free Margin</span>
                        <span className="text-green">
                          ${fmtUsd(stressResult.unified.freeCollateralUsd, 0)}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* Execution & Solana CPI / Pacifica Attestation Log */}
            <div>
              <div
                className="stat-label"
                style={{ marginBottom: 6, marginTop: 4 }}
              >
                On-Chain Execution &amp; Settlement Audit Trail
              </div>
              <div className="receipt-list mono">
                {account && account.recentReceipts.length > 0 ? (
                  account.recentReceipts.map((r) => (
                    <div className="receipt-item" key={r.id}>
                      <div className="kv-row">
                        <strong>{r.summary}</strong>
                        <span className="text-muted">
                          {new Date(r.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {r.solanaTx && (
                          <a
                            href={r.solanaTx.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="badge badge-green"
                            style={{ textDecoration: "none" }}
                          >
                            Solana Tx: {shortAddr(r.solanaTx.signature)} · Slot{" "}
                            {r.solanaTx.slot} ↗
                          </a>
                        )}
                        {r.phoenixCpiInstruction && (
                          <span className="badge badge-phoenix">
                            CPI: {r.phoenixCpiInstruction.discriminator} ·
                            Hawkeye ✓
                          </span>
                        )}
                        {r.pacificaAttestation && (
                          <span className="badge badge-pacifica">
                            Pacifica Sig · Nonce #{r.pacificaAttestation.nonce}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="receipt-item text-muted">
                    Execute a Trade or 1-Click Funding Yield above to anchor a
                    live Solana Prime Vault transaction.
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Column 3: Unified Prime Margin Vault & Cross-Venue Positions */}
        <section className="panel">
          <div className="panel-header">
            <span className="panel-title">Unified Prime Margin Vault</span>
            <button
              className="pill-btn"
              onClick={() => postJson("/api/reset", {})}
              disabled={busy}
            >
              Reset
            </button>
          </div>

          <div className="panel-body">
            {account ? (
              <>
                <div className="card mono">
                  <div className="kv-row">
                    <span className="text-muted">Unified Equity</span>
                    <strong style={{ fontSize: 16 }}>
                      ${fmtUsd(account.margin.equityUsd)}
                    </strong>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">USDC Collateral</span>
                    <span>${fmtUsd(account.margin.collateralUsd)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Unrealized PnL</span>
                    <span
                      className={
                        account.margin.unrealizedPnlUsd >= 0
                          ? "text-green"
                          : "text-red"
                      }
                    >
                      {account.margin.unrealizedPnlUsd >= 0 ? "+" : ""}$
                      {fmtUsd(account.margin.unrealizedPnlUsd)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Free Margin</span>
                    <strong className="text-green">
                      ${fmtUsd(account.margin.freeCollateralUsd)}
                    </strong>
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                    <button
                      className="btn-secondary"
                      style={{ flex: 1 }}
                      disabled={busy}
                      onClick={() => postJson("/api/deposit", { amountUsd: 5000 })}
                    >
                      +$5,000 USDC
                    </button>
                    <button
                      className="btn-secondary"
                      style={{ flex: 1 }}
                      disabled={busy}
                      onClick={() =>
                        postJson("/api/withdraw", { amountUsd: 1000 })
                      }
                    >
                      -$1,000 USDC
                    </button>
                  </div>
                </div>

                {/* Net-Delta Capital Efficiency */}
                <div className="savings-box mono">
                  <div className="kv-row">
                    <span className="stat-label">
                      Cross-Venue Margin Efficiency
                    </span>
                    <strong className="text-green">
                      {account.margin.capitalSavedPct.toFixed(1)}% Saved
                    </strong>
                  </div>
                  <div className="kv-row" style={{ marginTop: 6 }}>
                    <span className="text-muted">Gross / Net Exposure</span>
                    <span>
                      ${fmtUsd(account.margin.grossNotionalUsd, 0)} / $
                      {fmtUsd(account.margin.netNotionalUsd, 0)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Isolated Venues IM</span>
                    <span className="text-red">
                      ${fmtUsd(account.margin.isolatedInitialMarginUsd)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Prime Unified IM</span>
                    <strong className="text-green">
                      ${fmtUsd(account.margin.unifiedInitialMarginUsd)}
                    </strong>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Capital Freed</span>
                    <strong className="text-green">
                      ${fmtUsd(account.margin.capitalSavedUsd)}
                    </strong>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <div className="kv-row" style={{ marginBottom: 4 }}>
                      <span className="stat-label">Margin Utilization</span>
                      <span>
                        {account.margin.marginUtilizationPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${Math.min(
                            100,
                            account.margin.marginUtilizationPct
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                  {account.margin.netNotionalUsd > 50 && (
                    <button
                      className="rebalance-btn"
                      disabled={busy}
                      onClick={() => postJson("/api/rebalance", {})}
                    >
                      Auto-Neutralize ${fmtUsd(account.margin.netNotionalUsd, 0)}{" "}
                      Net Delta → Unlock Margin
                    </button>
                  )}
                </div>

                {/* Cross-Venue Positions with 1-Click Close */}
                <div>
                  <div className="stat-label" style={{ marginBottom: 6 }}>
                    Open Cross-Venue Positions ({openPositions.length})
                  </div>
                  <table className="pos-table mono">
                    <thead>
                      <tr>
                        <th>Mkt</th>
                        <th className="text-right">PHX</th>
                        <th className="text-right">PAC</th>
                        <th className="text-right">Net</th>
                        <th className="text-right">uPnL</th>
                        <th className="text-right"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {(openPositions.length > 0
                        ? openPositions
                        : (["SOL", "BTC", "ETH"] as MarketSymbol[])
                      ).map((m) => {
                        const p = account.positions[m];
                        const hasPos =
                          Math.abs(p.phoenixBase) > 1e-6 ||
                          Math.abs(p.pacificaBase) > 1e-6;
                        return (
                          <tr key={m}>
                            <td>
                              <strong>{m}</strong>
                            </td>
                            <td
                              className={`text-right ${
                                p.phoenixBase > 0
                                  ? "text-green"
                                  : p.phoenixBase < 0
                                  ? "text-red"
                                  : "text-muted"
                              }`}
                            >
                              {p.phoenixBase.toFixed(2)}
                            </td>
                            <td
                              className={`text-right ${
                                p.pacificaBase > 0
                                  ? "text-green"
                                  : p.pacificaBase < 0
                                  ? "text-red"
                                  : "text-muted"
                              }`}
                            >
                              {p.pacificaBase.toFixed(2)}
                            </td>
                            <td className="text-right">
                              <strong>{p.netBase.toFixed(2)}</strong>
                            </td>
                            <td
                              className={`text-right ${
                                p.unrealizedPnlUsd >= 0
                                  ? "text-green"
                                  : "text-red"
                              }`}
                            >
                              ${fmtUsd(p.unrealizedPnlUsd)}
                            </td>
                            <td className="text-right">
                              {hasPos && (
                                <button
                                  className="close-btn"
                                  disabled={busy}
                                  onClick={() =>
                                    postJson("/api/close", { symbol: m })
                                  }
                                >
                                  Close
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* On-Chain PDA Summary */}
                <div className="card mono" style={{ fontSize: 11 }}>
                  <div className="kv-row" style={{ marginBottom: 4 }}>
                    <span className="stat-label">On-Chain Prime Vault PDAs</span>
                    <span className="text-green">
                      {account.solanaConnected ? "Verified On-Chain" : "Offline"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Program ID</span>
                    <span title={account.programId}>
                      {shortAddr(account.programId)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Vault PDA</span>
                    <span title={account.vaultPda}>
                      {shortAddr(account.vaultPda)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Margin PDA</span>
                    <span title={account.marginPda}>
                      {shortAddr(account.marginPda)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">Phoenix Auth PDA</span>
                    <span title={account.phoenixAuthorityPda}>
                      {shortAddr(account.phoenixAuthorityPda)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="text-muted">USDC Custody</span>
                    <span>SPL Token CPI ✓</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="text-muted">Loading Prime Vault state...</div>
            )}
          </div>
        </section>
      </main>

      {toast && (
        <div className="toast-banner mono">
          <span className="text-green">✓</span>
          <div style={{ flex: 1 }}>
            <div>{toast.text}</div>
            {toast.explorerUrl && toast.sig && (
              <a
                href={toast.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="text-green"
                style={{ fontSize: 11 }}
              >
                Solana Tx {shortAddr(toast.sig)} ↗
              </a>
            )}
          </div>
          <button className="pill-btn" onClick={() => setToast(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
