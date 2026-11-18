/**
 * `qb guardia` — la revisión que corre cada 7 h el LaunchAgent `com.quantumbet.guardia` (y a mano o desde la otra Mac:
 * `tools/service.sh guardia` / `tools/remoto.sh guardia`). `--solo-ver` revisa y dice qué haría, sin tocar nada.
 * Decisión pura en src/service/guard.ts; aquí solo se juntan los datos (launchd, archivos, mando del bot) y se actúa.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAppConfig } from '../config/app-config.js';
import { botShortDescription, BotApiNotifier } from '../notify/bot-api.js';
import { silentLogger } from '../observability/logger.js';
import { decideGuard, readPulse, STOPPED_FILE, type GuardAction } from '../service/guard.js';
import { hostLabel, parseClaim, SERVICE_LABEL, TAKE_OVER_FILE } from '../service/leader.js';

const uid = () => process.getuid?.() ?? 501;
const target = () => `gui/${uid()}/${SERVICE_LABEL}`;
const plist = () => path.join(os.homedir(), 'Library/LaunchAgents', `${SERVICE_LABEL}.plist`);
const say = (m: string) => console.log(`${new Date().toLocaleString('sv-SE', { timeZone: 'America/Mexico_City' })} [guardia] ${m}`);

function launchdState(): { loaded: boolean; pid?: number } {
  try {
    const out = execFileSync('launchctl', ['print', target()], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = Number(out.match(/^\s*pid = (\d+)/m)?.[1]);
    return { loaded: true, ...(pid ? { pid } : {}) };
  } catch {
    return { loaded: false };
  }
}

/** Edad de un proceso por `ps -o etime` ([[dd-]hh:]mm:ss). */
function pidAgeMs(pid: number): number | undefined {
  try {
    const t = execFileSync('ps', ['-o', 'etime=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const m = t.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
    if (!m) return undefined;
    return (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function act(a: GuardAction, loaded: boolean): void {
  if (a.action === 'start') {
    // arranque «automático» (sin tomar el mando): si mientras tanto otra Mac lo tomó, el propio servicio se queda apagado
    if (!loaded) execFileSync('launchctl', ['bootstrap', `gui/${uid()}`, plist()], { stdio: 'ignore' });
    execFileSync('launchctl', ['kickstart', target()], { stdio: 'ignore' });
  } else if (a.action === 'restart') {
    execFileSync('launchctl', ['kickstart', '-k', target()], { stdio: 'ignore' });
  }
}

/** Espera hasta 4 min a que el servicio nuevo dé señal de vida. */
async function cameBack(dataDir: string, oldPid: number | undefined): Promise<boolean> {
  for (let i = 0; i < 24; i++) {
    await sleep(10_000);
    const { pid } = launchdState();
    const p = readPulse(dataDir);
    if (pid && pid !== oldPid && p && p.pid === pid && Date.now() - p.at < 3 * 60_000) return true;
  }
  return false;
}

export async function guardia(o: Record<string, unknown>): Promise<void> {
  const app = loadAppConfig();
  const host = hostLabel();
  const token = app.telegram.botToken;
  const holder = token ? parseClaim(await botShortDescription(token).read().catch(() => undefined))?.host : undefined;
  const st = launchdState();
  const input = {
    host,
    now: Date.now(),
    stoppedByHand: fs.existsSync(path.join(app.dataDir, STOPPED_FILE)),
    takeOver: fs.existsSync(path.join(app.dataDir, TAKE_OVER_FILE)),
    ...(holder ? { holder } : {}),
    loaded: st.loaded,
    ...(st.pid ? { pid: st.pid, pidAgeMs: pidAgeMs(st.pid) } : {}),
    pulse: readPulse(app.dataDir),
  };
  const d = decideGuard(input);
  const p = input.pulse;
  say(`${host}: ${st.pid ? `pid ${st.pid}` : 'sin proceso'}${p ? ` · última señal hace ${Math.round((Date.now() - p.at) / 1000)} s` : ' · sin señal de vida'}${holder ? ` · mando: ${holder}` : ''} → ${d.action === 'none' ? 'nada que hacer' : d.action === 'start' ? 'LEVANTAR' : 'REINICIAR'} (${d.reason})`);
  if (d.action === 'none' || o['solo-ver']) return;

  const bot = token && app.telegram.adminChatId ? new BotApiNotifier(token, app.telegram.adminChatId, silentLogger, fetch, [5_000, 30_000]) : undefined;
  try {
    act(d, st.loaded);
  } catch (e) {
    say(`no pude ${d.action === 'start' ? 'levantarlo' : 'reiniciarlo'}: ${e instanceof Error ? e.message : e}`);
  }
  const ok = await cameBack(app.dataDir, st.pid);
  say(ok ? 'de vuelta: ya da señal de vida' : 'sigue sin responder');
  if (input.takeOver && ok) return; // lo encendiste tú: el servicio ya avisa «🟢 conectado»
  const what = d.action === 'start' ? 'lo levanté' : 'lo reinicié';
  await bot?.send(ok
    ? `🛡️ <b>Guardia</b> · ${host}: ${d.reason}; ${what} y ya responde ✅`
    : `🛡️ <b>Guardia</b> · ${host}: ${d.reason}; ${what} pero <b>no responde</b> ❌\n<i>Revísalo desde la otra Mac: tools/remoto.sh estado</i>`).catch(() => undefined);
}
