/** Latency/error report over logs/bets-*.jsonl.  npm run report [-- --days 7] */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config/config.js';
import { summarize } from '../observability/metrics.js';
import type { PrepareResult } from '../model/result.js';

const cfg = loadConfig();
const i = process.argv.indexOf('--days');
const days = i > 0 ? Number(process.argv[i + 1]) : 7;
const since = Date.now() - days * 86_400_000;
const files = fs.existsSync(cfg.logDir) ? fs.readdirSync(cfg.logDir).filter((f) => /^bets-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) : [];
const results: PrepareResult[] = [];
for (const f of files) {
  for (const line of fs.readFileSync(path.join(cfg.logDir, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as PrepareResult;
      if (Date.parse(r.finishedAt) >= since) results.push(r);
    } catch {
      /* skip corrupt line */
    }
  }
}
console.log(JSON.stringify({ days, files: files.length, ...summarize(results) }, null, 2));
