import { useEffect, useMemo, useRef, useState } from "react";
import { PriceChart } from "./PriceChart";
import { PrimeCreditPanel, type PrimeCreditSummary } from "./PrimeCreditPanel";
import { PrimeRiskPanel } from "./PrimeRiskPanel";
import { SolvencyPanel } from "./SolvencyPanel";
import { AccountMenu } from "./AccountMenu";
import { usePrimeAuth } from "./PrivyAuth";
import { fetchWalletBalances, signAndSubmitVaultTx, type WalletBalances } from "./vaultFlow";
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

function legOf(p: object, v: VenueId): number {
  return (p as Record<string, number | undefined>)[`${v}Base`] ?? 0;
}

function shortAddr(addr?: string | null) {
  if (!addr || addr.length < 10) return addr ?? "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

type CenterTab = "chart" | "credit" | "funding" | "stress" | "treasury" | "solvency" | "info";

const TAB_TITLES: Record<CenterTab, string> = {
  chart: "Chart",
  credit: "Prime Credit",
  funding: "Funding Yield",
  stress: "Stress Test",
  treasury: "Treasury",
  solvency: "Proof of Reserves",
  info: "Vault",
};

/** Five top-level destinations; Risk and Vault hold two views each. */
const NAV_GROUPS: Array<{ label: string; tabs: CenterTab[]; hint: string }> = [
  { label: "Trade", tabs: ["chart"], hint: "Smart-routed trading across every venue" },
  { label: "Credit", tabs: ["credit"], hint: "Multi-collateral margin and USDC borrowing" },
  { label: "Earn", tabs: ["funding"], hint: "Cross-venue funding arbitrage" },
  { label: "Risk", tabs: ["stress", "treasury"], hint: "Stress tests, venue collateral and leg risk" },
  { label: "Vault", tabs: ["info", "solvency"], hint: "On-chain vault and proof of reserves" },
];

const groupOf = (tab: CenterTab) => NAV_GROUPS.find((g) => g.tabs.includes(tab)) ?? NAV_GROUPS[0];

export default function App() {
  const auth = usePrimeAuth();
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [symbol, setSymbol] = useState<MarketSymbol>("SOL");
  const [interval, setIntervalState] = useState<"1m" | "5m" | "15m" | "1h">("5m");
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [books, setBooks] = useState<Partial<Record<MarketSymbol, UnifiedBook>>>({});
  const [account, setAccount] = useState<PrimeAccountState | null>(null);

  // Backpack-style workspace tabs
  const [centerTab, setCenterTab] = useState<CenterTab>("chart");
  const [primeCredit, setPrimeCredit] = useState<PrimeCreditSummary | null>(null);
  const [venueMenu, setVenueMenu] = useState<null | "ticker" | "book">(null);
  const [bookVenues, setBookVenues] = useState<VenueId[]>([...ALL_VENUES]);
  const [candleSources, setCandleSources] = useState<VenueId[]>([]);
  const [vaultGov, setVaultGov] = useState<{
    cluster?: string;
    config: {
      admin: string;
      guardian: string;
      keeper: string;
      timelockSecs: number;
      maxAttestedPnlUsdc: number;
      paused: boolean;
      pending: { eta: number } | null;
    } | null;
  } | null>(null);
  const [health, setHealth] = useState<{ authMode?: "enforce" | "demo"; execution?: { mode?: string } } | null>(null);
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
  const [walletBalances, setWalletBalances] = useState<WalletBalances | null>(null);

  // Wallet balances for the funding / on-chain deposit flow in the Vault ticket.
  useEffect(() => {
    if (ticketMode !== "vault" || !auth.walletAddress) {
      setWalletBalances(null);
      return;
    }
    const ctrl = new AbortController();
    const load = () => fetchWalletBalances(auth.walletAddress!, ctrl.signal).then(setWalletBalances).catch(() => {});
    load();
    const id = setInterval(load, 15_000);
    return () => {
      ctrl.abort();
      clearInterval(id);
    };
  }, [ticketMode, auth.walletAddress]);

  async function walletVaultTx(action: "deposit" | "withdraw") {
    if (!auth.walletAddress || !auth.signTransaction) {
      void auth.login();
      return;
    }
    const amountUsd = Number(vaultAmount) || 0;
    if (amountUsd <= 0) {
      setErrorMsg("Enter a USDC amount");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const out = await signAndSubmitVaultTx({ owner: auth.walletAddress, action, amountUsd, sign: auth.signTransaction });
      if (out.account) setAccount(out.account as PrimeAccountState);
      setToast({ text: `Vault ${action} of ${amountUsd.toLocaleString()} USDC confirmed on Solana`, explorerUrl: out.explorerUrl, sig: out.signature });
      setTimeout(() => setToast(null), 6000);
      fetchWalletBalances(auth.walletAddress).then(setWalletBalances).catch(() => {});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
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
          if (old !== undefined && Math.abs(lv.size - old) > 1e-6) {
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

  useEffect(() => {
    if (!venueMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".bp-venue-menu-anchor")) setVenueMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setVenueMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [venueMenu]);

  // Live feed: subscribe to the active market only; reconnect with backoff.
  const wsRef = useRef<WebSocket | null>(null);
  const symbolRef = useRef(symbol);
  const ownerRef = useRef(activeOwner);
  symbolRef.current = symbol;
  ownerRef.current = activeOwner;

  useEffect(() => {
    let alive = true;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const connect = () => {
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        if (!alive) return;
        retry = 0;
        setWsConnected(true);
        ws.send(JSON.stringify({ type: "subscribe", symbol: symbolRef.current }));
      };
      ws.onclose = () => {
        if (!alive) return;
        setWsConnected(false);
        timer = setTimeout(connect, Math.min(10_000, 800 * 2 ** retry++));
      };
      ws.onmessage = (ev) => {
        if (!alive) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "book" && msg.book) {
            setBooks((prev) => ({ ...prev, [msg.symbol]: msg.book }));
          } else if (msg.type === "account" && !ownerRef.current && msg.account) {
            setAccount(msg.account);
          }
        } catch {
          // ignore malformed frames
        }
      };
    };
    connect();
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((h) => alive && h && setHealth(h))
      .catch(() => {});
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "subscribe", symbol }));
  }, [symbol]);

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
        .then((d) => {
          if (!alive || !d?.candles) return;
          setCandles(d.candles);
          setCandleSources(d.sources ?? []);
        })
        .catch(() => {});
    };
    setCandles([]);
    load();
    const t = setInterval(load, 30_000);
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
    if (centerTab !== "info") return;
    fetch("/api/vault/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setVaultGov(d))
      .catch(() => {});
  }, [centerTab]);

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
    // Seamless onboarding: acting while signed out opens Privy sign-up instead of failing.
    if (auth.privyConfigured && !auth.authenticated && health?.authMode === "enforce") {
      void auth.login();
      return;
    }
    if (auth.authenticated && !auth.walletAddress) {
      setErrorMsg("Your Solana wallet is still being created. Try again in a moment.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, owner: activeOwner }),
      });
      const data = await res.json();
      if (res.status === 401 && auth.privyConfigured) {
        void auth.login();
        setErrorMsg("Sign in to trade with your own account.");
      } else if (!res.ok) {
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
    const shown = (lv: { venue: VenueId }) => bookVenues.includes(lv.venue);
    const rawAsks = [...(activeBook?.asks ?? [])].filter(shown).sort((a, b) => a.price - b.price).slice(0, 10);
    const rawBids = [...(activeBook?.bids ?? [])].filter(shown).sort((a, b) => b.price - a.price).slice(0, 10);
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
  }, [activeBook, bookVenues]);

  const venueHealth = useMemo(() => {
    const rows = ALL_VENUES.map((v) => ({ v, snap: activeBook?.venues?.[v] }));
    const live = rows.filter((r) => r.snap?.healthy);
    const lat = live.map((r) => r.snap!.latencyMs).sort((a, b) => a - b);
    return { rows, live: live.length, medianMs: lat.length ? lat[Math.floor(lat.length / 2)] : null };
  }, [activeBook]);

  const currentFunding = useMemo(
    () => fundingOpps.find((f) => f.symbol === symbol) ?? fundingOpps[0],
    [fundingOpps, symbol]
  );

  const openPositions = useMemo(() => {
    if (!account) return [];
    return Object.values(account.positions).filter(
      (p) =>
        ALL_VENUES.some(
          (v) => Math.abs(((p as unknown as Record<string, number | undefined>)[`${v}Base`]) ?? 0) > 1e-6
        )
    );
  }, [account]);

  const positionVenues = useMemo(
    () => ALL_VENUES.filter((v) => openPositions.some((p) => Math.abs(legOf(p, v)) > 1e-6)),
    [openPositions]
  );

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
      {/* Main Column */}
      <div className="bp-main">
        {/* Top Bar (52px) */}
        <header className="bp-topbar">
          <div className="bp-topbar-left">
            <div className="bp-logo" title="Pennysia Prime" onClick={() => setCenterTab("chart")}>
              <img
                className="bp-logo-img"
                src={theme === "dark" ? "/brand/pennysia-logo-dark-mode.svg" : "/brand/pennysia-logo-light-mode.svg"}
                alt="Pennysia"
              />
              <span className="bp-logo-tag">Prime</span>
            </div>
            <nav className="bp-nav">
              {NAV_GROUPS.map((g) => (
                <button
                  key={g.label}
                  className={`bp-nav-btn ${g.tabs.includes(centerTab) ? "active" : ""}`}
                  onClick={() => {
                    setCenterTab(g.tabs[0]);
                    if (g.tabs[0] === "info") setDrawerTab("pda");
                  }}
                  title={g.hint}
                >
                  {g.label}
                </button>
              ))}
            </nav>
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
                    text: "Prime Demo done: multi-venue SOR order, delta-neutral hedge and leg-risk auto-unwind. Margin saved by netting is shown in your Prime account.",
                  });
                } finally {
                  setBusy(false);
                }
              }}
              title="Run 1-click end-to-end Prime Broker demo"
            >
              ▶ Prime Demo
            </button>

            <button
              className="bp-icon-btn"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title="Switch Theme"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>

            <AccountMenu
              onDeposit={() => setTicketMode("vault")}
              onNotify={(text) => {
                setToast({ text });
                setTimeout(() => setToast(null), 5000);
              }}
            />
          </div>
        </header>

        {auth.error && (
          <div className="bp-auth-banner">
            <span>{auth.error}</span>
            <button className="bp-link-btn" onClick={auth.clearError}>
              Dismiss
            </button>
          </div>
        )}

        {/* Main Workspace: Left (Prime Hero + Ticker + Chart/Book + Bottom Drawer) | Right (Ticket) */}
        <div className="bp-workspace">
          <div className="bp-left-col">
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
                  <div className="bp-pair-line">
                    <span className="bp-pair-title">{symbol}</span>
                    <span className="bp-chevron" aria-hidden>▾</span>
                  </div>
                  {activeTokenMeta && (
                    <div className="c-low" style={{ fontSize: 10.5, lineHeight: 1.1 }}>
                      {activeTokenMeta.name} · {activeTokenMeta.category}
                    </div>
                  )}
                </div>
                <span className="bp-lev-tag">{activeTokenMeta?.maxLeverage ?? 10}x</span>
              </button>

              <div className="bp-venue-menu-anchor">
                <button
                  type="button"
                  className={`bp-venue-trigger ${venueMenu === "ticker" ? "open" : ""}`}
                  onClick={() => setVenueMenu(venueMenu === "ticker" ? null : "ticker")}
                  title="Venue health and latency"
                >
                  <span className="bp-logo-stack">
                    {venueHealth.rows.slice(0, 4).map(({ v }) => (
                      <img key={v} src={VENUE_LABELS[v].logoUrl} alt="" />
                    ))}
                  </span>
                  <span className="bp-stat">
                    <span className="bp-stat-label">Venues</span>
                    <span className="bp-stat-val mono">
                      {venueHealth.live}/{ALL_VENUES.length}
                      {venueHealth.medianMs !== null && <span className="c-low"> · {venueHealth.medianMs}ms</span>}
                    </span>
                  </span>
                  <span className="bp-chevron" aria-hidden>▾</span>
                </button>
                {venueMenu === "ticker" && (
                  <VenueMenu
                    title={`${symbol} liquidity by venue`}
                    book={activeBook}
                    onClose={() => setVenueMenu(null)}
                  />
                )}
              </div>

              <div className="bp-ticker-stats">
                <div className="bp-stat">
                  <span className={`bp-stat-big mono bp-color-ease ${priceTick.dir === "down" ? "c-red" : "c-green"}`}>
                    {fmtPrice(activeBook?.midPrice)}
                    {priceTick.dir && (
                      <span className="bp-tick-arrow">
                        {priceTick.dir === "up" ? "▲" : "▼"}
                      </span>
                    )}
                  </span>
                  <span className="bp-stat-label">Consolidated mid</span>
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
              </div>

            </div>

            {/* Middle Split              </div>
            </div>

            {/* Middle Split: Chart / Yield / Stress (Left) + Order Book (Center-Right) */}
            <div className="bp-mid-grid">
              {/* Chart & Analytics Card */}
              <div className="bp-card" style={{ display: "flex", flexDirection: "column" }}>
                <div className="bp-card-head">
                  {groupOf(centerTab).tabs.length > 1 ? (
                    <div className="bp-seg-tabs">
                      {groupOf(centerTab).tabs.map((t) => (
                        <button
                          key={t}
                          className={`bp-seg-tab ${centerTab === t ? "active" : ""}`}
                          onClick={() => setCenterTab(t)}
                        >
                          {TAB_TITLES[t]}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="bp-card-title">{TAB_TITLES[centerTab]}</span>
                  )}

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
                    sources={candleSources}
                    theme={theme}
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
                          Capture funding spreads between venues across 24 markets, margined once in the Prime Vault.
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
                              <td style={{ fontWeight: 700 }}>{o.symbol}</td>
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
                      Vault architecture
                    </div>
                    <div className="bp-kv-list mono">
                      <div className="bp-kv">
                        <span className="bp-kv-k">Solana Program</span>
                        <span>{account?.programId ?? "—"}</span>
                      </div>
                      <div className="bp-kv">
                        <span className="bp-kv-k">Phoenix execution</span>
                        <span className="c-yellow">Pinocchio CPI in the program (market accounts not wired yet)</span>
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

                    <div style={{ fontWeight: 700, fontSize: 14, margin: "16px 0 8px" }}>Governance</div>
                    {vaultGov?.config ? (
                      <div className="bp-kv-list mono">
                        <div className="bp-kv">
                          <span className="bp-kv-k">Admin (multisig)</span>
                          <span>{shortAddr(vaultGov.config.admin)}</span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Guardian (pause / veto)</span>
                          <span>{shortAddr(vaultGov.config.guardian)}</span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Keeper</span>
                          <span>{shortAddr(vaultGov.config.keeper)}</span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Change timelock</span>
                          <span>{(vaultGov.config.timelockSecs / 3600).toFixed(0)}h</span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Max PnL per keeper attestation</span>
                          <span>{fmtUsd(vaultGov.config.maxAttestedPnlUsdc, 0)}</span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Status</span>
                          <span className={vaultGov.config.paused ? "c-red" : "c-green"}>
                            {vaultGov.config.paused ? "Paused (withdrawals still open)" : "Active"}
                          </span>
                        </div>
                        <div className="bp-kv">
                          <span className="bp-kv-k">Pending change</span>
                          <span>
                            {vaultGov.config.pending
                              ? `Applies after ${new Date(vaultGov.config.pending.eta * 1000).toLocaleString()}`
                              : "None"}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="c-low" style={{ fontSize: 12 }}>
                        Vault not deployed on {vaultGov?.cluster ?? "this cluster"} yet. Once live, the admin is a Squads
                        multisig, every config change waits out a 24h timelock, and a guardian can pause new risk
                        while withdrawals stay open.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Order Book Card (Backpack signature compact center book) */}
              <div className="bp-card bp-book-card">
                <div className="bp-card-head">
                  <span className="bp-card-title">Order Book</span>
                  <div className="bp-venue-menu-anchor">
                    <button
                      type="button"
                      className={`bp-filter-btn ${venueMenu === "book" ? "open" : ""}`}
                      onClick={() => setVenueMenu(venueMenu === "book" ? null : "book")}
                      title="Choose which venues the book shows"
                    >
                      {bookVenues.length === ALL_VENUES.length ? "All venues" : `${bookVenues.length} venues`}
                      <span className="bp-chevron" aria-hidden>▾</span>
                    </button>
                    {venueMenu === "book" && (
                      <VenueMenu
                        title="Show liquidity from"
                        book={activeBook}
                        selected={bookVenues}
                        onToggle={(v) =>
                          setBookVenues((prev) =>
                            prev.includes(v) ? (prev.length > 1 ? prev.filter((x) => x !== v) : prev) : [...prev, v]
                          )
                        }
                        onAll={() => setBookVenues([...ALL_VENUES])}
                        onClose={() => setVenueMenu(null)}
                        align="right"
                      />
                    )}
                  </div>
                </div>

                  <>
                    <div className="bp-book-cols">
                      <span>Price (USD)</span>
                      <span>Size ({symbol})</span>
                      <span>Total</span>
                    </div>

                    <div className="bp-book-rows mono">
                      {asksView.map((lv, idx) => {
                        const delta = obDeltaMap.get(`a:${lv.price}`);
                        const sizeAnim = delta?.kind === "up" ? "ob-size-up" : delta?.kind === "down" ? "ob-size-down" : "";
                        return (
                          <div
                            key={`a-${asksView.length - idx}`}
                            className="bp-book-row"
                            onClick={() => {
                              setSide("buy");
                              setSizeInput(fmtSize(lv.size));
                            }}
                          >
                            <div
                              className="bp-depth-bar ask"
                              style={{ transform: `scaleX(${Math.min(1, lv.cum / maxCum)})` }}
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
                        className={`bp-book-mid-px ${priceTick.dir === "down" ? "c-red" : "c-green"}`}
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
                        const sizeAnim = delta?.kind === "up" ? "ob-size-up" : delta?.kind === "down" ? "ob-size-down" : "";
                        return (
                          <div
                            key={`b-${idx}`}
                            className="bp-book-row"
                            onClick={() => {
                              setSide("sell");
                              setSizeInput(fmtSize(lv.size));
                            }}
                          >
                            <div
                              className="bp-depth-bar bid"
                              style={{ transform: `scaleX(${Math.min(1, lv.cum / maxCum)})` }}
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
                          {positionVenues.map((v) => (
                            <th key={v} title={VENUE_LABELS[v].name}>{VENUE_LABELS[v].short}</th>
                          ))}
                          <th>Net Delta</th>
                          <th>Mark</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {openPositions.map((p) => {
                          const net = p.netBase;
                          const fmtLeg = (v: number) =>
                            Math.abs(v) < 1e-6 ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
                          return (
                            <tr key={p.symbol}>
                              <td style={{ fontWeight: 700 }}>{p.symbol}</td>
                              {positionVenues.map((v) => {
                                const leg = legOf(p, v);
                                return (
                                  <td key={v} className={leg > 0 ? "c-green" : leg < 0 ? "c-red" : "c-low"}>
                                    {fmtLeg(leg)}
                                  </td>
                                );
                              })}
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
                          <th>Saved vs 1 venue</th>
                          <th>Solana Tx</th>
                        </tr>
                      </thead>
                      <tbody>
                        {account.recentReceipts.slice(0, 8).map((r) => (
                          <tr key={r.id}>
                            <td className="c-low">{new Date(r.timestamp).toLocaleTimeString()}</td>
                            <td>{r.summary.split(" · ")[0]}</td>
                            <td className="c-green">
                              {!r.savings
                                ? "—"
                                : r.savings.noSingleVenueCouldFill
                                  ? "Only fillable split"
                                  : `${r.savings.savedBps.toFixed(1)} bps · ${fmtUsd(r.savings.savedUsd)}`}
                            </td>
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
                {account ? fmtUsd(account.margin.freeCollateralUsd) : "—"}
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
                      {selectedVenues.length}/{ALL_VENUES.length} active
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
                    <span className="bp-kv-k">
                      {quote?.bestSingleVenue
                        ? `Saved vs ${VENUE_LABELS[quote.bestSingleVenue].name} alone`
                        : "Saved vs best single venue"}
                    </span>
                    <span className="c-green">
                      {!quote
                        ? "—"
                        : quote.bestSingleVenue === null && quote.filledSize > 0
                          ? "No single venue fills this"
                          : `${quote.savingsVsBestSingleBps.toFixed(1)} bps · ${fmtUsd(quote.savingsVsBestSingleUsd)}`}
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
                      {fmtUsd(hedgePreview.saved, 0)}{hedgePreview.isolated > 0 ? ` (${((hedgePreview.saved / hedgePreview.isolated) * 100).toFixed(1)}%)` : ""}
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
                {auth.authenticated && auth.walletAddress ? (
                  <>
                    <div className="bp-field-label">
                      <span>Wallet {auth.walletKind === "embedded" ? "(Privy)" : "(external)"}</span>
                      <span className="mono c-low" style={{ fontSize: 11 }}>
                        {walletBalances?.usdc != null ? `${walletBalances.usdc.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC` : "—"}
                        {walletBalances?.sol != null ? ` · ${walletBalances.sol.toFixed(4)} SOL` : ""}
                      </span>
                    </div>
                    {walletBalances?.needsSolForFees && (
                      <div className="c-yellow" style={{ fontSize: 11 }}>
                        Your wallet needs a little SOL (about 0.01) for network fees.
                      </div>
                    )}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <button
                        className="bp-cta buy"
                        disabled={busy || !auth.signTransaction}
                        onClick={() => walletVaultTx("deposit")}
                        title="Sign with your wallet: moves USDC into the Prime Vault on Solana"
                      >
                        {busy ? "Waiting for signature…" : "Deposit from wallet"}
                      </button>
                      <button
                        className="bp-cta secondary"
                        disabled={busy || !auth.signTransaction}
                        onClick={() => walletVaultTx("withdraw")}
                        title="Sign with your wallet: returns USDC from the Prime Vault"
                      >
                        Withdraw to wallet
                      </button>
                    </div>
                    {auth.fundWallet && (walletBalances?.usdc ?? 0) < (Number(vaultAmount) || 0) && (
                      <button className="bp-cta secondary" onClick={() => auth.fundWallet?.(Number(vaultAmount) || undefined)}>
                        Add USDC to wallet (card or exchange)
                      </button>
                    )}
                    <div className="c-low" style={{ fontSize: 11 }}>Demo balance (no wallet signature)</div>
                  </>
                ) : (
                  auth.privyConfigured && (
                    <button className="bp-cta buy" onClick={auth.login}>
                      Sign up to deposit from your own wallet
                    </button>
                  )
                )}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <button
                    className="bp-cta secondary"
                    disabled={busy}
                    onClick={() => postJson("/api/deposit", { amountUsd: Number(vaultAmount) || 5000 })}
                  >
                    Demo deposit
                  </button>
                  <button
                    className="bp-cta secondary"
                    disabled={busy}
                    onClick={() => postJson("/api/withdraw", { amountUsd: Number(vaultAmount) || 1000 })}
                  >
                    Demo withdraw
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

            {/* Prime account summary (was the second header row) */}
            <div className="bp-account-card">
              <div className="bp-account-head">
                <span>Prime account</span>
                <span className="mono c-low">
                  {account ? `${account.margin.marginUtilizationPct.toFixed(1)}% margin used` : "—"}
                </span>
              </div>
              <div className="bp-progress">
                <div
                  className="bp-progress-fill"
                  style={{ width: `${Math.min(100, account?.margin.marginUtilizationPct ?? 0)}%` }}
                />
              </div>
              <div className="bp-account-grid mono">
                <span className="bp-kv-k">Equity</span>
                <span>{account ? fmtUsd(account.margin.equityUsd) : "—"}</span>
                <span className="bp-kv-k">Margin saved by netting</span>
                <span className="c-green">
                  {account ? `${fmtUsd(account.margin.capitalSavedUsd, 0)} · ${account.margin.capitalSavedPct.toFixed(0)}%` : "—"}
                </span>
                <span className="bp-kv-k">Credit available</span>
                <span>
                  {primeCredit ? fmtUsd(primeCredit.availableCreditUsd, 0) : "—"}
                  {primeCredit && primeCredit.borrowedUsdc > 0 && (
                    <span className="c-low"> · debt {fmtUsd(primeCredit.borrowedUsdc, 0)}</span>
                  )}
                </span>
                <span className="bp-kv-k">Collateral carry</span>
                <span className="c-green">
                  {primeCredit ? `+${primeCredit.blendedCollateralYieldAprPct.toFixed(2)}% APY` : "—"}
                </span>
              </div>
            </div>
          </aside>
        </div>

        <footer className="bp-footer mono">
          <span className="bp-footer-item" title={wsConnected ? "Live stream connected" : "Reconnecting to stream"}>
            <span className={`bp-dot ${wsConnected ? "green" : "red"}`} />
            {wsConnected ? "Live" : "Reconnecting"}
          </span>
          <span className="bp-footer-item" title={`Program ${account?.programId ?? ""}`}>
            <span className={`bp-dot ${account?.solanaConnected ? "green" : "red"}`} />
            Solana {account?.solanaCluster ?? "localnet"}
          </span>
          <span className="bp-footer-item">
            Venues {venueHealth.live}/{ALL_VENUES.length}
            {venueHealth.medianMs !== null && ` · ${venueHealth.medianMs}ms`}
          </span>
          <span className="bp-footer-item">
            Execution {health?.execution?.mode === "live" ? "live" : "paper"}
          </span>
          <span className="bp-footer-spacer" />
          <span className="bp-footer-item c-low">Pennysia Prime</span>
        </footer>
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
                  Live liquidity consolidated across {ALL_VENUES.length} Solana perp venues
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
                              <div style={{ fontWeight: 700 }}>{t.symbol}</div>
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
                                <img
                                  key={v}
                                  src={VENUE_LABELS[v].logoUrl}
                                  alt={VENUE_LABELS[v].name}
                                  title={`${VENUE_LABELS[v].name}${live ? "" : " (not listed or offline)"}`}
                                  className="bp-venue-logo-sm"
                                  style={{ opacity: live ? 1 : 0.25, filter: live ? undefined : "grayscale(1)" }}
                                />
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

function VenueMenu({
  title,
  book,
  selected,
  onToggle,
  onAll,
  onClose,
  align = "left",
}: {
  title: string;
  book: UnifiedBook | null;
  selected?: VenueId[];
  onToggle?: (v: VenueId) => void;
  onAll?: () => void;
  onClose: () => void;
  align?: "left" | "right";
}) {
  return (
    <div className={`bp-venue-menu ${align}`} role="menu">
      <div className="bp-venue-menu-head">
        <span>{title}</span>
        {onAll ? (
          <button className="bp-link-btn" onClick={onAll}>
            Select all
          </button>
        ) : (
          <button className="bp-link-btn" onClick={onClose}>
            Close
          </button>
        )}
      </div>
      <div className="bp-venue-menu-cols mono">
        <span>Venue</span>
        <span>Bid</span>
        <span>Ask</span>
        <span>Latency</span>
      </div>
      {ALL_VENUES.map((v) => {
        const snap = book?.venues?.[v];
        const meta = VENUE_LABELS[v];
        const on = selected ? selected.includes(v) : true;
        const Row = onToggle ? "button" : "div";
        return (
          <Row
            key={v}
            className={`bp-venue-menu-row ${onToggle ? "toggle" : ""} ${on ? "" : "off"}`}
            onClick={onToggle ? () => onToggle(v) : undefined}
          >
            <span className="bp-venue-menu-name">
              {onToggle && <span className={`bp-check ${on ? "on" : ""}`} aria-hidden />}
              <img src={meta.logoUrl} alt="" className="bp-venue-logo-xs" />
              {meta.name}
            </span>
            <span className="mono c-green">{snap?.healthy ? fmtPrice(snap.bestBid) : "—"}</span>
            <span className="mono c-red">{snap?.healthy ? fmtPrice(snap.bestAsk) : "—"}</span>
            <span className="mono bp-venue-menu-lat">
              <span className={`bp-dot ${snap?.healthy ? "green" : "red"}`} />
              {snap?.healthy ? `${snap.latencyMs}ms` : "offline"}
            </span>
          </Row>
        );
      })}
    </div>
  );
}
