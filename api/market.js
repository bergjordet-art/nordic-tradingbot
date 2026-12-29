const SYMBOLS = [
  { symbol: "EQNR.OL", name: "Equinor", market: "Oslo", currency: "NOK" },
  { symbol: "DNB.OL", name: "DNB Bank", market: "Oslo", currency: "NOK" },
  { symbol: "KOG.OL", name: "Kongsberg Gruppen", market: "Oslo", currency: "NOK" },
  { symbol: "NVDA", name: "NVIDIA", market: "USA", currency: "USD" },
  { symbol: "MSFT", name: "Microsoft", market: "USA", currency: "USD" },
  { symbol: "AMD", name: "Advanced Micro Devices", market: "USA", currency: "USD" }
];
const avg = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : null;
function calcRsi(closes, end, period=14) {
  if (end < period) return null;
  let gains=0, losses=0;
  for(let i=end-period+1;i<=end;i++){const d=closes[i]-closes[i-1];if(d>0)gains+=d;else losses-=d;}
  if(losses===0)return 100;
  return 100-100/(1+gains/period/(losses/period));
}
async function loadOne(item) {
  const url=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?range=6mo&interval=1d&events=history`;
  const response=await fetch(url,{headers:{"User-Agent":"Mozilla/5.0 NordicTradingbot/1.0"}});
  if(!response.ok)throw new Error("Datakilden svarte "+response.status);
  const payload=await response.json(), result=payload?.chart?.result?.[0];
  if(!result)throw new Error(payload?.chart?.error?.description||"Ingen kursdata");
  const q=result.indicators?.quote?.[0];
  const rows=(result.timestamp||[]).map((time,i)=>({time:time*1000,open:q?.open?.[i],high:q?.high?.[i],low:q?.low?.[i],close:q?.close?.[i],volume:q?.volume?.[i]}))
    .filter(x=>[x.open,x.high,x.low,x.close].every(Number.isFinite));
  if(rows.length<55)throw new Error("For få datapunkter");
  const closes=rows.map(x=>x.close);
  const bars=rows.map((b,i)=>{
    const sma20=i>=19?avg(closes.slice(i-19,i+1)):null;
    const sma50=i>=49?avg(closes.slice(i-49,i+1)):null;
    const rsi=i>=14?calcRsi(closes,i):null;
    const prev=rows.slice(Math.max(0,i-20),i);
    const avgVol=prev.length?avg(prev.map(x=>x.volume).filter(Number.isFinite)):null;
    const volumeRatio=avgVol&&Number.isFinite(b.volume)?b.volume/avgVol:null;
    const priorHigh=prev.length?Math.max(...prev.map(x=>x.high)):null;
    const buy= i>=50 && b.close>sma20 && sma20>sma50 && rsi>=55 && rsi<=70 && volumeRatio>=1.5 && b.close>priorHigh;
    return {...b,sma20,sma50,rsi,volumeRatio,buy};
  });
  const last=bars[bars.length-1];
  return {...item,price:last.close,date:new Date(last.time).toISOString(),sma20:last.sma20,sma50:last.sma50,rsi:last.rsi,volumeRatio:last.volumeRatio,passed:[last.close>last.sma20&&last.sma20>last.sma50,last.rsi>=55&&last.rsi<=70,last.volumeRatio>=1.5,last.buy].filter(Boolean).length,signal:last.buy?"BUY":"WAIT",currency:result.meta?.currency||item.currency,bars:bars.slice(-130)};
}
module.exports=async function handler(req,res){
  res.setHeader("Cache-Control","s-maxage=60, stale-while-revalidate=120");
  if(req.method!=="GET")return res.status(405).json({error:"Method not allowed"});
  const results=await Promise.all(SYMBOLS.map(async item=>{try{return await loadOne(item);}catch(error){return {...item,signal:"ERROR",error:error.message};}}));
  return res.status(200).json({source:"Yahoo Finance chart data",fetchedAt:new Date().toISOString(),disclaimer:"Delayed/unofficial data. Simulation only.",results});
};