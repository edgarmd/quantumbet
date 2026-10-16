import { NovibetSession } from '../../src/books/novibet/session.js';
import { listMatches } from '../../src/books/novibet/feed.js';
import { silentLogger } from '../../src/observability/logger.js';

const session = new NovibetSession({ headless: false }, silentLogger);
const matches = await listMatches(session, 0);
const m = matches.find((x) => x.numMarkets > 20) ?? matches[0];
console.log(JSON.stringify(m, null, 2));
await session.stop();
