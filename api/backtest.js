const UNIVERSE = [
  {symbol:"EQNR.OL",name:"Equinor",currency:"NOK"},
  {symbol:"DNB.OL",name:"DNB",currency:"NOK"},
  {symbol:"KOG.OL",name:"Kongsberg Gruppen",currency:"NOK"},
  {symbol:"NVDA",name:"NVIDIA",currency:"USD"},
  {symbol:"MSFT",name:"Microsoft",currency:"USD"},
  {symbol:"AMD",name:"AMD",currency:"USD"}
];
const FX=10.5, SPREAD=.0015, MAX_ALLOC=.40, MAX_POS=2;
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
function indicators(rows){
 const c=rows.map(x=>x.close);
 return rows.map((b,i)=>{
  const sma20=i>=19?avg(c.slice(i-19,i+1)):null;
  const sma50=i>=49?avg(c.slice(i-49,i+1)):null;
  let gain=0,loss=0;
  if(i>=14)for(let j=i-13;j<=i;j++){const d=c[j]-c[j-1];if(d>0)gain+=d;else loss-=d;}
  const rsi=i<14?null:loss===0?100:100-100/(1+gain/loss);
  const prev=rows.slice(Math.max(0,i-20),i);
  const v=avg(prev.map(x=>x.volume).filter(Number.isFinite));
  const vr=v&&Number.isFinite(b.volume)?b.volume/v:null;
  const breakout=prev.length===20&&b.close>Math.max(...prev.map(x=>x.high));
  return {...b,sma20,sma50,rsi,volumeRatio:vr,buy:i>=50&&b.close>sma20&&sma20>sma50&&rsi>=55&&rsi<=70&&vr>=1.5&&breakout};
 });
}
async function history(item){
 const url=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?range=5y&interval=1d&events=history`;
 const r=await fetch(url,{headers:{"User-Agent":"Mozilla/5.0 NordicTradingbot/1.0","Accept":"application/json"}});
 if(!r.ok)throw new Error(item.symbol+": datakilde svarte "+r.status);
 const j=await r.json(),z=j?.chart?.result?.[0],q=z?.indicators?.quote?.[0];
 if(!z||!q)throw new Error(item.symbol+": mangler kursdata");
 const rows=(z.timestamp||[]).map((t,i)=>({date:new Date(t*1000).toISOString().slice(0,10),time:t,open:q.open?.[i],high:q.high?.[i],low:q.low?.[i],close:q.close?.[i],volume:q.volume?.[i]}))
  .filter(x=>[x.open,x.high,x.low,x.close].every(Number.isFinite));
 if(rows.length<260)throw new Error(item.symbol+": for få historiske datapunkter ("+rows.length+")");
 return {...item,bars:indicators(rows)};
}
function runPortfolio(series,risk){
 let cash=100000,positions=[],trades=[],equityCurve=[100000],peak=100000,maxDD=0,feesTotal=0,skipped=0;
 const dates=[...new Set(series.flatMap(s=>s.bars.map(b=>b.date)))].sort();
 const byDate=new Map();
 for(const s of series)for(let i=0;i<s.bars.length;i++){
  const b=s.bars[i];if(!byDate.has(b.date))byDate.set(b.date,[]);
  byDate.get(b.date).push({s,b,i});
 }
 const commission=currency=>currency==="USD"?1*FX:29;
 const nok=(price,currency)=>price*(currency==="USD"?FX:1);
 function exit(pos,b,price,reason,date){
  const fx=pos.currency==="USD"?FX:1,notional=pos.qty*price*fx;
  const fee=commission(pos.currency),spread=notional*SPREAD;
  const proceeds=notional-fee-spread;cash+=proceeds;
  const pnl=proceeds-pos.entryCost;
  feesTotal+=fee+spread;
  trades.push({symbol:pos.symbol,name:pos.name,entryDate:pos.entryDate,exitDate:date,entry:pos.entry,exit:price,qty:pos.qty,pnl,reason});
  positions=positions.filter(p=>p!==pos);
 }
 for(const date of dates){
  const todays=byDate.get(date)||[];
  // Exit existing positions first. Stop takes priority if stop and target occur in the same daily candle.
  for(const item of todays){
   const b=item.b, s=item.s, pos=positions.find(p=>p.symbol===s.symbol);
   if(!pos)continue;
   if(b.low<=pos.stop)exit(pos,b,b.open<pos.stop?b.open:pos.stop,"Stop-loss",date);
   else if(b.high>=pos.target)exit(pos,b,pos.target,"Mål 4 %",date);
   else if(b.close<b.sma20||b.sma20<b.sma50)exit(pos,b,b.close,"Trendbrudd",date);
  }
  // Entry at today's open from yesterday's completed signal.
  for(const item of todays){
   const {s,b,i}=item,prev=s.bars[i-1];
   if(!prev?.buy||positions.length>=MAX_POS||positions.some(p=>p.symbol===s.symbol))continue;
   const price=b.open,fx=s.currency==="USD"?FX:1,unit=price*fx,fee=commission(s.currency);
   const riskPerShare=unit*(.02+SPREAD*2);
   const qtyRisk=Math.floor((risk-fee*2)/riskPerShare);
   const equity=cash+positions.reduce((v,p)=>v+p.qty*p.entry* (p.currency==="USD"?FX:1),0);
   const qtyAlloc=Math.floor(equity*MAX_ALLOC/unit);
   const qtyCash=Math.floor((cash-fee)/(unit*(1+SPREAD)));
   const qty=Math.max(0,Math.min(qtyRisk,qtyAlloc,qtyCash));
   if(qty<1){skipped++;continue;}
   const notional=qty*unit,entryFee=fee,entrySpread=notional*SPREAD;
   const targetGross=notional*.04,roundTripEstimate=fee*2+notional*SPREAD*2;
   // Do not take a trade unless 4% target has at least 1x extra cost coverage.
   if(targetGross-roundTripEstimate<roundTripEstimate){skipped++;continue;}
   const entryCost=notional+entryFee+entrySpread;
   if(entryCost>cash){skipped++;continue;}
   cash-=entryCost;feesTotal+=entryFee+entrySpread;
   positions.push({symbol:s.symbol,name:s.name,currency:s.currency,qty,entry:price,entryDate:date,entryCost,stop:price*.98,target:price*1.04});
   // Conservative same-day intraday check after entry at the open.
   if(b.low<=price*.98)exit(positions[positions.length-1],b,Math.min(b.open,price*.98),"Stop-loss (inngangsdagen)",date);
   else if(b.high>=price*1.04)exit(positions[positions.length-1],b,price*1.04,"Mål 4 % (inngangsdagen)",date);
  }
  const mark=cash+positions.reduce((v,p)=>{
   const s=series.find(x=>x.symbol===p.symbol);
   let latest=p.entry;
   for(const bar of s.bars){if(bar.date>date)break;if(bar.date<=date)latest=bar.close;}
   return v+p.qty*nok(latest,p.currency);
  },0);
  equityCurve.push(mark);peak=Math.max(peak,mark);maxDD=Math.max(maxDD,(peak-mark)/peak);
 }
 const lastDate=dates[dates.length-1];
 // Mark remaining open positions at last available close; do not force a fictional exit.
 const open=positions.map(p=>{
  const s=series.find(x=>x.symbol===p.symbol),b=s.bars[s.bars.length-1],value=p.qty*nok(b.close,p.currency);
  return {symbol:p.symbol,name:p.name,qty:p.qty,entryDate:p.entryDate,entry:p.entry,last:b.close,unrealized:value-p.entryCost};
 });
 const openValue=open.reduce((a,p)=>a+p.qty*nok(series.find(s=>s.symbol===p.symbol).bars.slice(-1)[0].close,series.find(s=>s.symbol===p.symbol).currency),0);
 const finalValue=cash+openValue;
 const wins=trades.filter(t=>t.pnl>0),losses=trades.filter(t=>t.pnl<=0);
 const grossWin=wins.reduce((a,t)=>a+t.pnl,0),grossLoss=-losses.reduce((a,t)=>a+t.pnl,0);
 return {risk,start:100000,finalValue,net:finalValue-100000,returnPct:(finalValue/100000-1)*100,maxDrawdownPct:maxDD*100,closedTrades:trades.length,skippedTrades:skipped,winRatePct:trades.length?wins.length/trades.length*100:0,profitFactor:grossLoss?grossWin/grossLoss:(grossWin?null:0),estimatedCosts:feesTotal,openPositions:open,tradeLog:trades.slice(-30),lastDate};
}
module.exports=async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="GET")return res.status(405).json({error:"Method not allowed"});
 try{
  const loaded=await Promise.all(UNIVERSE.map(history));
  const results=[100,500,1000].map(r=>runPortfolio(loaded,r));
  return res.status(200).json({source:"Yahoo Finance chart API (uoffisiell)",periodYears:5,startingCapital:100000,fxUsdNok:FX,spreadPerSidePct:SPREAD*100,commissionNokPerSide:29,commissionUsdPerSide:1,universe:loaded.map(s=>({symbol:s.symbol,name:s.name,currency:s.currency,bars:s.bars.length,from:s.bars[0].date,to:s.bars[s.bars.length-1].date})),results,disclaimer:"Historisk simulering, ikke faktisk Nordnet-handel. Yahoo Finance er en uoffisiell datakilde. Fast USD/NOK 10,50, estimerte kostnader, ingen skatt, utbytte eller slippage utover spread. Daglige OHLC-data kan ikke fastslå rekkefølgen på stop og mål; stop prioriteres konservativt."});
 }catch(e){return res.status(502).json({error:e.message||"Kunne ikke hente historiske data"});}
};