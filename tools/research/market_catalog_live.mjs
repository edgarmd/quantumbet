const B='https://sb2frontend-altenar2.biahosted.com/api/';
const C='culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const get=async(p,q)=>{const r=await fetch(`${B}${p}?${C}&${q}`);if(!r.ok)throw new Error(p+' '+r.status);return r.json();};
const sport=process.argv[2], sportId={soccer:66,tennis:68,basketball:67}[sport], N=+process.argv[3]||12;
const up=await get('widget/GetUpcoming',`sportId=${sportId}&eventCount=100`);
const champs=new Map((up.champs||[]).map(c=>[c.id,c.name]));
// pick events with most markets (mc)
const evs=up.events.filter(e=>e.sportId===sportId).sort((a,b)=>(b.mc||0)-(a.mc||0)).slice(0,N);
console.log('upcoming events:',up.events.length,'picked mc:',evs.map(e=>e.mc).join(','));
const agg=new Map();
for(const e of evs){
  const d=await get('widget/GetEventDetails',`eventId=${e.id}&showNonBoosts=false`);
  const odds=new Map(d.odds.map(o=>[o.id,o]));
  const grp=new Map();for(const g of d.marketGroups||[])for(const id of g.marketIds)grp.set(id,g.name);
  for(const m of [...d.markets,...(d.childMarkets||[])]){
    const ids=(m.desktopOddIds||[]).flat();
    const os=ids.map(i=>odds.get(i)).filter(Boolean);
    const k=m.typeId;
    const a=agg.get(k)||{typeId:k,names:new Set(),count:0,oddTypes:new Set(),ex:'',groups:new Set(),hasCompetitor:false};
    a.names.add(m.name.replace(/\s+/g,' ').trim());a.count++;os.forEach(o=>a.oddTypes.add(o.typeId));
    if(grp.get(m.id))a.groups.add(grp.get(m.id));
    if(m.competitorId)a.hasCompetitor=true;
    if(!a.ex)a.ex=os.slice(0,3).map(o=>o.name.replace(/\s+/g,' ').trim()).join(' | ');
    agg.set(k,a);
  }
  process.stderr.write(`${d.name} [${champs.get(e.champId)}] markets=${d.markets.length}\n`);
}
for(const a of [...agg.values()].sort((x,y)=>x.typeId-y.typeId))
  console.log([a.typeId,a.count+'/'+evs.length,[...a.names].slice(0,2).join(' ~ ').slice(0,70),'odd:'+[...a.oddTypes].slice(0,6).join(','),a.hasCompetitor?'C':'','{'+[...a.groups].slice(0,2).join(',')+'}',a.ex.slice(0,70)].join('\t'));
