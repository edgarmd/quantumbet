const B='https://sb2frontend-altenar2.biahosted.com/api/';
const C='culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const get=async(p,q='')=>{const t=performance.now();const r=await fetch(`${B}${p}?${C}&${q}`);const txt=await r.text();let j;try{j=JSON.parse(txt)}catch{j=txt.slice(0,200)};return {status:r.status,ms:Math.round(performance.now()-t),kb:Math.round(txt.length/1024),j};};
const show=(n,r)=>{const j=r.j;console.log(`\n# ${n} status=${r.status} ${r.ms}ms ${r.kb}KB keys=`+(typeof j==='object'?Object.keys(j).join(','):j));};
for (const [n,p,q] of [
 ['GetTopEvents','widget/GetTopEvents','sportId=66&eventCount=50'],
 ['GetHighlights','widget/GetHighlights','sportId=66&eventCount=50'],
 ['GetTopSportMenu','widget/GetTopSportMenu',''],
 ['GetFavouritesChamps','widget/GetFavouritesChamps',''],
 ['GetUpcoming p1','widget/GetUpcoming','sportId=66&eventCount=100&pageCount=1'],
 ['GetUpcoming p2','widget/GetUpcoming','sportId=66&eventCount=100&pageCount=2'],
 ['GetUpcoming page2','widget/GetUpcoming','sportId=66&eventCount=100&page=2'],
 ['GetPopularBets','widget/GetPopularBets','sportId=66'],
]) { const r=await get(p,q); show(n,r); const j=r.j; if(j&&j.events){ const ch=new Map((j.champs||[]).map(c=>[c.id,c.name])); console.log(' events',j.events.length,'pageCount',j.pageCount,'page',j.page, j.events.slice(0,6).map(e=>`${e.name} [${ch.get(e.champId)}] mc=${e.mc} ${e.startDate}`).join('\n  ')); }
  else if (j && typeof j==='object') console.log(JSON.stringify(j).slice(0,700)); }
const menu=(await get('widget/GetSportMenu','period=0')).j;
const s=menu.sports.find(x=>x.id===66); console.log('\n# soccer menu cats',s.catIds.length, 'count', s.count);
const champIds=new Set(menu.categories.filter(c=>s.catIds.includes(c.id)).flatMap(c=>c.champIds||[]));
console.log('soccer champs', champIds.size, 'first champs order:', menu.categories.filter(c=>s.catIds.includes(c.id)).slice(0,8).map(c=>c.name+':'+(c.champIds||[]).slice(0,3).map(id=>menu.champs.find(x=>x.id===id)?.name).join('/')).join(' | '));
console.log('champ fields', Object.keys(menu.champs[0]).join(','), 'cat fields', Object.keys(menu.categories[0]).join(','));
console.log(JSON.stringify(menu.champs.slice(0,3)));
