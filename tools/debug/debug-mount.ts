// Starts the browser session N times with fresh profiles and reports mount failures + page errors.
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { loadConfig } from '../../src/config/config.js';
import { BrowserSession } from '../../src/browser/session.js';
import { createLogger } from '../../src/observability/logger.js';
const n = Number(process.argv[2] ?? 4);
const log = createLogger({ level: 'warn', dir: null });
for (let i = 0; i < n; i++) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-mount-'));
  const s = new BrowserSession(loadConfig(process.env, { profileDir, logDir: profileDir }), log);
  const t = Date.now();
  try {
    await s.start();
    console.log(`#${i} mounted in ${Date.now() - t} ms; reloads=${s.recentErrors.length ? 'errors seen' : 0}`);
  } catch (e) {
    console.log(`#${i} FAILED after ${Date.now() - t} ms: ${(e as Error).message}`);
  }
  console.log('   errors:', JSON.stringify(s.recentErrors.filter((x) => !/metrics\/as|sentry|google|doubleclick|optimove|freshchat/.test(x)).slice(-10), null, 1));
  await s.close();
}
