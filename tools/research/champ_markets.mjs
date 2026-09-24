const API='https://sb2frontend-altenar2.biahosted.com/api/';
const Q='culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
for (const [name,id] of [['Liga MX',10009],['NFL',3281],['MLB',3286],['NBA',2980],['Premier',2936]]) {
  const j=await (await fetch(`${API}widget/GetEventsByChamp?${Q}&champIds=${id}`)).json();
  const odds=new Map(j.odds.map(o=>[o.id,o])); const mk=new Map(j.markets.map(m=>[m.id,m]));
  const ev=j.events[0];
  console.log(`\n== ${name}: ${ev.name} ${ev.startDate} headers=${j.headers.map(h=>h.typeId+':'+h.name).join(' / ')}`);
  for (const mid of ev.marketIds) { const m=mk.get(mid); console.log(`   mkt typeId=${m.typeId} sv=${m.sv??'-'} name=${m.name} keys=${Object.keys(m).join(',')} odds=${m.oddIds.map(i=>{const o=odds.get(i); return `${o.name}@${o.price}[t${o.typeId},s${o.oddStatus}]`}).join(' | ')}`); }
}
