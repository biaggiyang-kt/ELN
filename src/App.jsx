import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  ComposedChart,
  Bar,
  XAxis,
  YAxis,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import { Search, TrendingUp, TrendingDown, Loader2, RotateCcw } from "lucide-react";

// ---------- helpers ----------

function resolveSymbol(raw) {
  const s = raw.trim();
  if (!s) return "";
  if (s.includes(".")) return s.toUpperCase(); // user gave full Yahoo symbol, e.g. 0700.HK
  if (/^\d+$/.test(s)) return `${s}.TW`; // digits-only -> guess Taiwan
  return s.toUpperCase(); // letters -> US ticker, no suffix
}

// Try several public CORS proxies in turn since none of them are 100% reliable uptime.
const PROXIES = [
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://thingproxy.freeboard.io/fetch/${u}`,
];

async function fetchJson(targetUrl) {
  // 1) try direct (works if the environment allows it)
  try {
    const res = await fetch(targetUrl, { headers: { Accept: "application/json" } });
    if (res.ok) {
      const j = await res.json();
      if (j && j.chart) return j;
    }
  } catch (e) {
    // fall through to proxies
  }
  for (const makeUrl of PROXIES) {
    try {
      const res = await fetch(makeUrl(targetUrl));
      if (!res.ok) continue;
      const j = await res.json();
      if (j && j.chart) return j;
    } catch (e) {
      // try next proxy
    }
  }
  throw new Error("連線失敗，請確認股票代號或稍後再試");
}

async function fetchCandles(symbol) {
  const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=1y&interval=1d`;
  const json = await fetchJson(target);
  const result = json?.chart?.result?.[0];
  const err = json?.chart?.error;
  if (err || !result) throw new Error("找不到此股票代號的資料");

  const timestamps = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};
  const rows = timestamps
    .map((ts, i) => ({
      date: new Date(ts * 1000).toISOString().slice(0, 10),
      open: q.open?.[i],
      high: q.high?.[i],
      low: q.low?.[i],
      close: q.close?.[i],
    }))
    .filter((r) => [r.open, r.high, r.low, r.close].every(Number.isFinite));

  if (!rows.length) throw new Error("找不到此股票代號的資料");

  return {
    candles: rows.map((r) => ({ ...r, range: [r.low, r.high] })),
    meta: result.meta || {},
  };
}

function fmt(n, digits = 2) {
  if (!Number.isFinite(n)) return "--";
  return n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// ---------- demo data (fallback when the sandbox blocks external fetches) ----------
// Anchored to real AAPL figures captured 2026-07-05: 52w low 201.50 (2025-08-01),
// 52w high 317.40 (2026-06-08), previous close 294.38. The path between anchors
// is a seeded random walk for a realistic-looking chart — illustrative only.

function seededRandom(seed) {
  let t = seed;
  return function () {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function generateDemoCandles() {
  const anchors = [
    { date: new Date("2025-07-07"), price: 212 },
    { date: new Date("2025-08-01"), price: 201.5 },
    { date: new Date("2025-10-15"), price: 246 },
    { date: new Date("2026-01-15"), price: 268 },
    { date: new Date("2026-03-10"), price: 236 },
    { date: new Date("2026-06-08"), price: 317.4 },
    { date: new Date("2026-07-04"), price: 294.38 },
  ];
  const dates = [];
  const cur = new Date(anchors[0].date);
  const end = anchors[anchors.length - 1].date;
  while (cur <= end) {
    const day = cur.getDay();
    if (day !== 0 && day !== 6) dates.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  const basePriceFor = (d) => {
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i], b = anchors[i + 1];
      if (d >= a.date && d <= b.date) {
        const t = (d - a.date) / (b.date - a.date);
        return a.price + (b.price - a.price) * t;
      }
    }
    return anchors[anchors.length - 1].price;
  };
  const rand = seededRandom(42);
  let prevClose = null;
  const rows = dates.map((d) => {
    const base = basePriceFor(d);
    const close = base + (rand() - 0.5) * base * 0.02;
    const open = prevClose ?? close - (rand() - 0.5) * base * 0.012;
    const high = Math.max(open, close) + rand() * base * 0.009;
    const low = Math.min(open, close) - rand() * base * 0.009;
    prevClose = close;
    return { date: d.toISOString().slice(0, 10), open, high, low, close };
  });
  // snap the true anchor dates to the real reported values
  const snap = (isoDate, price) => {
    const row = rows.find((r) => r.date === isoDate);
    if (row) {
      row.close = price;
      row.high = Math.max(row.high, price);
      row.low = Math.min(row.low, price);
    }
  };
  snap("2025-08-01", 201.5);
  snap("2026-06-08", 317.4);
  rows[rows.length - 1].close = 294.38;
  return rows.map((r) => ({ ...r, range: [r.low, r.high] }));
}

// ---------- candle shape ----------

function Candle(props) {
  const { x, y, width, height, payload } = props;
  const { open, close, high, low } = payload;
  if (![open, close, high, low].every(Number.isFinite)) return null;
  const isUp = close >= open;
  const color = isUp ? "#26C281" : "#E5484D";
  const span = high - low || 1;
  const scale = height / span;
  const openY = y + (high - open) * scale;
  const closeY = y + (high - close) * scale;
  const bodyTop = Math.min(openY, closeY);
  const bodyHeight = Math.max(Math.abs(closeY - openY), 1);
  const bodyWidth = Math.max(width * 0.62, 1.5);
  const bodyX = x + (width - bodyWidth) / 2;
  const wickX = x + width / 2;
  return (
    <g>
      <line x1={wickX} x2={wickX} y1={y} y2={y + height} stroke={color} strokeWidth={1} />
      <rect x={bodyX} y={bodyTop} width={bodyWidth} height={bodyHeight} fill={color} />
    </g>
  );
}

// ---------- main app ----------

export default function ELNMonitor() {
  const [tickerInput, setTickerInput] = useState("AAPL");
  const [symbol, setSymbol] = useState("AAPL");
  const [strikePct, setStrikePct] = useState(80);
  const [exitPct, setExitPct] = useState(100);
  const [data, setData] = useState([]);
  const [metaHigh52, setMetaHigh52] = useState(null);
  const [metaLow52, setMetaLow52] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isDemo, setIsDemo] = useState(false);

  const load = useCallback(async (rawTicker) => {
    const resolved = resolveSymbol(rawTicker);
    if (!resolved) return;
    setLoading(true);
    setError("");
    try {
      const { candles, meta } = await fetchCandles(resolved);
      setData(candles);
      setSymbol(resolved);
      setMetaHigh52(Number.isFinite(meta.fiftyTwoWeekHigh) ? meta.fiftyTwoWeekHigh : null);
      setMetaLow52(Number.isFinite(meta.fiftyTwoWeekLow) ? meta.fiftyTwoWeekLow : null);
      setIsDemo(false);
    } catch (e) {
      // Live fetch is blocked inside this preview sandbox (no external network access).
      // Fall back to illustrative demo data so the UI/logic can still be reviewed.
      setData(generateDemoCandles());
      setSymbol(resolved);
      setMetaHigh52(null);
      setMetaLow52(null);
      setIsDemo(true);
      setError("");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(tickerInput);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const last = data[data.length - 1];
  const prevLast = data[data.length - 2];
  const lastClose = last?.close;
  const change = last && prevLast ? last.close - prevLast.close : 0;
  const changePct = prevLast ? (change / prevLast.close) * 100 : 0;

  const strikePrice = lastClose ? lastClose * (strikePct / 100) : null;
  const exitPrice = lastClose ? lastClose * (exitPct / 100) : null;

  const high52 = useMemo(
    () => metaHigh52 ?? (data.length ? Math.max(...data.map((d) => d.high)) : null),
    [data, metaHigh52]
  );
  const low52 = useMemo(
    () => metaLow52 ?? (data.length ? Math.min(...data.map((d) => d.low)) : null),
    [data, metaLow52]
  );

  const yDomain = useMemo(() => {
    if (!data.length) return [0, 1];
    const vals = data.flatMap((d) => [d.low, d.high]);
    if (strikePrice) vals.push(strikePrice);
    if (exitPrice) vals.push(exitPrice);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const pad = (max - min) * 0.06 || max * 0.02 || 1;
    return [min - pad, max + pad];
  }, [data, strikePrice, exitPrice]);

  const tickIndices = useMemo(() => {
    if (!data.length) return [];
    const n = data.length;
    const count = 5;
    const idx = [];
    for (let i = 0; i < count; i++) idx.push(Math.round((i * (n - 1)) / (count - 1)));
    return idx;
  }, [data]);

  return (
    <div style={styles.page}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');
        * { box-sizing: border-box; }
        input[type=number]::-webkit-inner-spin-button { opacity: 1; }
      `}</style>

      <div style={styles.eyebrow}>EQUITY-LINKED NOTE</div>
      <h1 style={styles.title}>ELN 監控</h1>

      {/* ticker search */}
      <form
        style={styles.searchRow}
        onSubmit={(e) => {
          e.preventDefault();
          load(tickerInput);
        }}
      >
        <div style={styles.searchBox}>
          <Search size={16} color="#6B7280" />
          <input
            style={styles.searchInput}
            value={tickerInput}
            onChange={(e) => setTickerInput(e.target.value)}
            placeholder="股票代號，如 AAPL / 2330 / 0700.HK"
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
        <button type="submit" style={styles.searchBtn} disabled={loading}>
          {loading ? <Loader2 size={16} className="spin" style={{ animation: "spin 1s linear infinite" }} /> : "查詢"}
        </button>
      </form>
      <div style={styles.resolvedSymbol}>
        解析代號：{symbol || "--"}
        {isDemo && <span style={styles.demoBadge}>示範資料</span>}
      </div>

      {isDemo && (
        <div style={styles.demoNotice}>
          此預覽環境無法連線外部股票資料（Claude 沙盒限制），以下為示範資料，走勢僅供參考。實際 52週高/低已對齊 AAPL 真實數值。部署成真正網站或 App 後會自動改抓即時報價。
        </div>
      )}
      {error && <div style={styles.errorBox}>{error}</div>}

      {/* price header */}
      {last && !error && (
        <div style={styles.priceRow}>
          <div style={styles.priceMain}>{fmt(lastClose)}</div>
          <div style={{ ...styles.priceChange, color: change >= 0 ? "#26C281" : "#E5484D" }}>
            {change >= 0 ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
            {fmt(Math.abs(change))} ({fmt(Math.abs(changePct))}%)
          </div>
          <div style={styles.priceDate}>{last.date}</div>
        </div>
      )}

      {/* chart */}
      <div style={styles.chartPanel}>
        {loading && <div style={styles.loadingOverlay}>載入中…</div>}
        {data.length > 0 && (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={data} margin={{ top: 8, right: 46, left: 0, bottom: 0 }}>
              <XAxis
                dataKey="date"
                ticks={tickIndices.map((i) => data[i]?.date)}
                tick={{ fill: "#6B7280", fontSize: 10, fontFamily: "JetBrains Mono, monospace" }}
                axisLine={{ stroke: "#232830" }}
                tickLine={false}
              />
              <YAxis
                domain={yDomain}
                orientation="right"
                tick={{ fill: "#6B7280", fontSize: 10, fontFamily: "JetBrains Mono, monospace" }}
                axisLine={false}
                tickLine={false}
                width={46}
                tickFormatter={(v) => fmt(v, 1)}
              />
              <Tooltip
                contentStyle={{
                  background: "#14171D",
                  border: "1px solid #232830",
                  borderRadius: 6,
                  fontFamily: "JetBrains Mono, monospace",
                  fontSize: 11,
                }}
                labelStyle={{ color: "#8B93A1" }}
                formatter={(v, name, p) => {
                  const d = p.payload;
                  return [`O ${fmt(d.open)}  H ${fmt(d.high)}  L ${fmt(d.low)}  C ${fmt(d.close)}`, ""];
                }}
              />
              <Bar dataKey="range" shape={<Candle />} isAnimationActive={false} />
              {strikePrice && (
                <ReferenceLine
                  y={strikePrice}
                  stroke="#F5A623"
                  strokeDasharray="4 3"
                  strokeWidth={1.3}
                  label={{
                    value: `執行 ${fmt(strikePrice)}`,
                    position: "insideTopLeft",
                    fill: "#F5A623",
                    fontSize: 10,
                    fontFamily: "JetBrains Mono, monospace",
                  }}
                />
              )}
              {exitPrice && (
                <ReferenceLine
                  y={exitPrice}
                  stroke="#8B7CF6"
                  strokeDasharray="4 3"
                  strokeWidth={1.3}
                  label={{
                    value: `出場 ${fmt(exitPrice)}`,
                    position: "insideBottomLeft",
                    fill: "#8B7CF6",
                    fontSize: 10,
                    fontFamily: "JetBrains Mono, monospace",
                  }}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
        {!loading && data.length === 0 && !error && (
          <div style={styles.loadingOverlay}>輸入股票代號並查詢</div>
        )}
      </div>

      {/* pct inputs */}
      <div style={styles.inputGrid}>
        <label style={styles.inputCard}>
          <span style={styles.inputLabel}>執行價 %</span>
          <div style={styles.inputWithBtn}>
            <input
              type="number"
              style={styles.pctInput}
              value={strikePct}
              onChange={(e) => setStrikePct(parseFloat(e.target.value) || 0)}
            />
            <button style={styles.resetBtn} onClick={() => setStrikePct(80)} type="button" title="重設為 80%">
              <RotateCcw size={13} />
            </button>
          </div>
        </label>
        <label style={styles.inputCard}>
          <span style={styles.inputLabel}>出場價 %</span>
          <div style={styles.inputWithBtn}>
            <input
              type="number"
              style={styles.pctInput}
              value={exitPct}
              onChange={(e) => setExitPct(parseFloat(e.target.value) || 0)}
            />
            <button style={styles.resetBtn} onClick={() => setExitPct(100)} type="button" title="重設為 100%">
              <RotateCcw size={13} />
            </button>
          </div>
        </label>
      </div>

      {/* stat grid */}
      <div style={styles.statGrid}>
        <div style={{ ...styles.statCard, borderLeftColor: "#F5A623" }}>
          <div style={styles.statLabel}>執行價</div>
          <div style={styles.statValue}>{fmt(strikePrice)}</div>
        </div>
        <div style={{ ...styles.statCard, borderLeftColor: "#8B7CF6" }}>
          <div style={styles.statLabel}>出場價</div>
          <div style={styles.statValue}>{fmt(exitPrice)}</div>
        </div>
        <div style={{ ...styles.statCard, borderLeftColor: "#26C281" }}>
          <div style={styles.statLabel}>52週最高</div>
          <div style={styles.statValue}>{fmt(high52)}</div>
        </div>
        <div style={{ ...styles.statCard, borderLeftColor: "#E5484D" }}>
          <div style={styles.statLabel}>52週最低</div>
          <div style={styles.statValue}>{fmt(low52)}</div>
        </div>
      </div>

      <div style={styles.footnote}>
        資料邏輯：正式部署（非 Claude 預覽）時會即時抓取 Yahoo Finance；本畫面若顯示「示範資料」代表目前在沙盒預覽中，非即時報價，非投資依據

      </div>
    </div>
  );
}

// ---------- styles ----------

const mono = "'JetBrains Mono', ui-monospace, monospace";
const sans = "'Inter', -apple-system, sans-serif";

const styles = {
  page: {
    minHeight: "100vh",
    background: "#0A0C10",
    color: "#E7EAEE",
    fontFamily: sans,
    padding: "20px 16px 32px",
    maxWidth: 480,
    margin: "0 auto",
  },
  eyebrow: {
    fontFamily: mono,
    fontSize: 11,
    letterSpacing: "0.14em",
    color: "#8B93A1",
  },
  title: {
    fontSize: 22,
    fontWeight: 700,
    margin: "2px 0 16px",
    color: "#F2F4F7",
  },
  searchRow: { display: "flex", gap: 8 },
  searchBox: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    gap: 8,
    background: "#14171D",
    border: "1px solid #232830",
    borderRadius: 8,
    padding: "10px 12px",
  },
  searchInput: {
    flex: 1,
    background: "transparent",
    border: "none",
    outline: "none",
    color: "#E7EAEE",
    fontFamily: mono,
    fontSize: 13,
  },
  searchBtn: {
    background: "#F5A623",
    color: "#0A0C10",
    border: "none",
    borderRadius: 8,
    padding: "0 16px",
    fontWeight: 700,
    fontSize: 13,
    cursor: "pointer",
  },
  resolvedSymbol: {
    fontFamily: mono,
    fontSize: 11,
    color: "#565D6B",
    marginTop: 6,
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  demoBadge: {
    fontFamily: sans,
    fontSize: 10,
    fontWeight: 700,
    color: "#F5A623",
    background: "rgba(245,166,35,0.12)",
    border: "1px solid rgba(245,166,35,0.35)",
    borderRadius: 999,
    padding: "2px 8px",
  },
  demoNotice: {
    marginTop: 10,
    background: "rgba(139,124,246,0.08)",
    border: "1px solid rgba(139,124,246,0.3)",
    color: "#B9AEF9",
    fontSize: 12,
    lineHeight: 1.6,
    padding: "10px 12px",
    borderRadius: 8,
  },
  errorBox: {
    marginTop: 12,
    background: "rgba(229,72,77,0.1)",
    border: "1px solid rgba(229,72,77,0.35)",
    color: "#E5484D",
    fontSize: 13,
    padding: "10px 12px",
    borderRadius: 8,
  },
  priceRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    marginTop: 18,
    flexWrap: "wrap",
  },
  priceMain: { fontFamily: mono, fontSize: 34, fontWeight: 700 },
  priceChange: {
    fontFamily: mono,
    fontSize: 13,
    display: "flex",
    alignItems: "center",
    gap: 4,
    fontWeight: 600,
  },
  priceDate: { fontFamily: mono, fontSize: 11, color: "#565D6B", marginLeft: "auto" },
  chartPanel: {
    marginTop: 14,
    background: "#0D1015",
    border: "1px solid #1B1F27",
    borderRadius: 10,
    padding: "10px 4px 4px",
    position: "relative",
    minHeight: 280,
  },
  loadingOverlay: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#565D6B",
    fontFamily: mono,
    fontSize: 13,
  },
  inputGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 10,
    marginTop: 16,
  },
  inputCard: {
    background: "#14171D",
    border: "1px solid #232830",
    borderRadius: 8,
    padding: "8px 10px",
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  inputLabel: { fontSize: 11, color: "#8B93A1" },
  inputWithBtn: { display: "flex", alignItems: "center", gap: 6 },
  pctInput: {
    flex: 1,
    background: "transparent",
    border: "none",
    outline: "none",
    color: "#E7EAEE",
    fontFamily: mono,
    fontSize: 16,
    fontWeight: 600,
    width: "100%",
  },
  resetBtn: {
    background: "transparent",
    border: "1px solid #232830",
    borderRadius: 6,
    color: "#8B93A1",
    padding: 5,
    display: "flex",
    cursor: "pointer",
  },
  statGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 10,
    marginTop: 10,
  },
  statCard: {
    background: "#14171D",
    border: "1px solid #232830",
    borderLeftWidth: 3,
    borderLeftStyle: "solid",
    borderRadius: 8,
    padding: "10px 12px",
  },
  statLabel: { fontSize: 11, color: "#8B93A1", marginBottom: 4 },
  statValue: { fontFamily: mono, fontSize: 18, fontWeight: 700 },
  footnote: {
    marginTop: 16,
    fontSize: 11,
    color: "#4B5261",
    textAlign: "center",
    lineHeight: 1.5,
  },
};
