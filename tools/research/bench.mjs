// Latency benchmark of the public Altenar endpoints used for resolution.
const Q = 'culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const API = 'https://sb2frontend-altenar2.biahosted.com/api/';
const N = Number(process.argv[2] || 15);
const [eventId, oddId] = [17641964, 4531684142];

async function time(label, fn) {
  const xs = []; let size = 0;
  for (let i = 0; i < N; i++) { const s = performance.now(); const r = await fn(i); const b = await r.text(); size = b.length; xs.push(performance.now() - s); }
  xs.sort((a, b) => a - b);
  const p = (q) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))].toFixed(0);
  console.log(`${label.padEnd(34)} p50=${p(0.5)}ms p90=${p(0.9)}ms min=${xs[0].toFixed(0)}ms max=${xs.at(-1).toFixed(0)}ms size=${(size / 1024).toFixed(1)}KB`);
}
const terms = ['monterrey', 'america', 'guadalajara', 'real madrid', 'yankees', 'lakers', 'chiefs', 'barcelona', 'atlas', 'toluca', 'tigres', 'pumas', 'cruz azul', 'dodgers', 'arsenal'];
await time('SearchEvents (varied terms)', (i) => fetch(`${API}widget/SearchEvents?${Q}&searchString=${encodeURIComponent(terms[i % terms.length])}`));
await time('GetEventsByChamp (Liga MX)', () => fetch(`${API}widget/GetEventsByChamp?${Q}&champIds=10009`));
await time('GetUpcoming (soccer, 10)', () => fetch(`${API}widget/GetUpcoming?${Q}&eventCount=10&sportId=66`));
await time('GetEventDetails (full)', () => fetch(`${API}widget/GetEventDetails?${Q}&eventId=${eventId}&showNonBoosts=false`));
await time('GetEventsByOdds (1 odd)', () => fetch(`${API}Widget/GetEventsByOdds?${Q}&oddIds=${oddId}`));
await time('GetOddsStates POST (1 odd)', () => fetch(`${API}Widget/GetOddsStates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ culture: 'es-ES', timezoneOffset: 360, integration: 'playdoit2', deviceType: 1, numFormat: 'en-GB', countryCode: 'MX', odds: [{ oddId, price: 3.6, eventId, marketTypeId: 1, selectionTypeId: 1, sportTypeId: 1, isBoost: false, marketSliceType: 0 }] }) }));
await time('GetSportMenu', () => fetch(`${API}widget/GetSportMenu?${Q}&period=0`));
await time('GetLivenow (soccer)', () => fetch(`${API}widget/GetLivenow?${Q}&eventCount=50&sportId=66`));
