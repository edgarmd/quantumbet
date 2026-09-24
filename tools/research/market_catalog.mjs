import fs from 'node:fs';
const API='https://sb2frontend-altenar2.biahosted.com/api/', Q='culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const get=async(p)=>(await fetch(API+p+(p.includes('?')?'&':'?')+Q)).json();
const menu=await get('widget/GetSportMenu?period=0');
const champByName=(n)=>menu.champs.find(c=>c.name===n);
const sports=[['soccer','Liga MX'],['american_football','NFL'],['baseball','MLB'],['basketball','NBA'],['ice_hockey','NHL'],['tennis',null]];
const out={};
for (const [key,champName] of sports) {
  let eventId;
  if (champName && champByName(champName)) { const l=await get(`widget/GetEventsByChamp?champIds=${champByName(champName).id}`); eventId=l.events.sort((a,b)=>(b.mc||0)-(a.mc||0))[0]?.id; }
  if (!eventId) { const sid={tennis:68, ice_hockey:70}[key]; const u=await get(`widget/GetUpcoming?eventCount=20&sportId=${sid}`); eventId=u.events.sort((a,b)=>(b.mc||0)-(a.mc||0))[0]?.id; }
  const d=await get(`widget/GetEventDetails?eventId=${eventId}&showNonBoosts=false`);
  const odds=new Map(d.odds.map(o=>[o.id,o]));
  const groups=Object.fromEntries(d.marketGroups.map(g=>[g.id,g.name]));
  const inGroup=(mid)=>d.marketGroups.filter(g=>g.marketIds.includes(mid)).map(g=>g.name).join('/');
  out[key]={eventId, name:d.name, sport:d.sport, markets:d.markets.filter(m=>(m.desktopOddIds||[]).length).map(m=>{const ids=m.desktopOddIds.flat(); return {typeId:m.typeId, name:m.name, variant:m.variant??null, groups:inGroup(m.id), nOdds:ids.length, sample:ids.slice(0,4).map(i=>odds.get(i)).filter(Boolean).map(o=>`${o.name}[t${o.typeId}]`)}})};
  fs.writeFileSync(`api/details_${key}.json`, JSON.stringify(d));
  console.log(`== ${key}: ${d.name} (${eventId}) markets=${d.markets.length}`);
  for (const m of out[key].markets.slice(0,28)) console.log(`   ${String(m.typeId).padStart(6)} ${m.name.padEnd(48).slice(0,48)} v=${m.variant} g=${m.groups.slice(0,22)} n=${m.nOdds} ${m.sample.join(' | ').slice(0,110)}`);
}
fs.writeFileSync('api/market_catalog_raw.json', JSON.stringify(out,null,1));
