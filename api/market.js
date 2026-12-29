const SYMBOLS = [
  { symbol: "EQNR.OL", name: "Equinor", market: "Oslo", currency: "NOK" },
  { symbol: "DNB.OL", name: "DNB Bank", market: "Oslo", currency: "NOK" },
  { symbol: "KOG.OL", name: "Kongsberg Gruppen", market: "Oslo", currency: "NOK" },
  { symbol: "NVDA", name: "NVIDIA", market: "USA", currency: "USD" },
  { symbol: "MSFT", name: "Microsoft", market: "USA", currency: "USD" },
  { symbol: "AMD", name: "Advanced Micro Devices", market: "USA", currency: "USD" }
];

function average(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}
function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change; else losses -= change;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}
async function loadOne(item) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?range=6mo&interval=1d&events=history`;
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 NordicTradingbot/1.0" } });
  if (!response.ok) throw new Error("Markedsdatakilden svarte " + response.status);
  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  if (!result) throw new Error(payload?.chart?.error?.description || "Ingen kursdata");
  const q = result.indicators?.quote?.[0];
  const rows = (result.timestamp || []).map((time, i) => ({
    time: time * 1000, close: q?.close?.[i], high: q?.high?.[i], volume: q?.volume?.[i]
  })).filter(x => Number.isFinite(x.close) && Number.isFinite(x.high));
  if (rows.length < 55) throw new Error("For få historiske datapunkter");
  const closes = rows.map(x => x.close);
  const last = rows[rows.length - 1];
  const sma20 = average(closes.slice(-20));
  const sma50 = average(closes.slice(-50));
  const rsi14 = rsi(closes.slice(-60), 14);
  const previous = rows.slice(-21, -1);
  const priorHigh = Math.max(...previous.map(x => x.high));
  const avgVol = average(rows.slice(-21, -1).map(x => x.volume).filter(Number.isFinite));
  const volumeRatio = avgVol && Number.isFinite(last.volume) ? last.volume / avgVol : null;
  const checks = {
    trend: last.close > sma20 && sma20 > sma50,
    momentum: rsi14 >= 55 && rsi14 <= 70,
    volume: volumeRatio !== null && volumeRatio >= 1.5,
    breakout: last.close > priorHigh
  };
  const passed = Object.values(checks).filter(Boolean).length;
  return {
    ...item, price: last.close, date: new Date(last.time).toISOString(),
    sma20, sma50, rsi: rsi14, volumeRatio, checks, passed,
    signal: passed === 4 ? "BUY" : "WAIT",
    currency: result.meta?.currency || item.currency
  };
}
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const results = await Promise.all(SYMBOLS.map(async item => {
    try { return await loadOne(item); }
    catch (error) { return { ...item, signal: "ERROR", error: error.message }; }
  }));
  return res.status(200).json({
    source: "Yahoo Finance chart data",
    fetchedAt: new Date().toISOString(),
    disclaimer: "Data may be delayed or unavailable. Not an execution signal.",
    results
  });
};