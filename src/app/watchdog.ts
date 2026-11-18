/**
 * 24/7 watchdog: when nobody is at the computer, the bot is the only way to know the system is alive.
 *   - alerts when a component stays unhealthy (Telegram reading, Playdoit page, Playdoit index, Novibet feed), and again when it
 *     recovers — never a message per check; a probe with `repeatMs` reminds every `repeatMs` while it lasts (a 403 that lasts
 *     days must not be a single message lost in the chat);
 *   - a daily "sigo activo" heartbeat at `heartbeatHour` (local time) with uptime and what was read;
 *   - the Mac went to sleep (lid closed on battery: the process only runs ~45 s every ~16 min): the jump of the wall clock between
 *     ticks is detected and NO ⚠️/✅ is sent while it lasts (2026-11-13 → 16: ~53 of them); once awake for good, ONE «💤» message.
 * Pure decision logic over injected probes, so it is unit-tested without timers or network.
 */
export interface WatchProbe {
  /** Stable key, e.g. "telegram". */
  key: string;
  label: string;
  /** undefined = healthy; otherwise the problem in one line. */
  check: () => Promise<string | undefined> | string | undefined;
  /** How long it must stay unhealthy before alerting (ms). */
  graceMs: number;
  /** Remind every `repeatMs` while it stays unhealthy (undefined = alert once). */
  repeatMs?: number;
}

export interface WatchdogDeps {
  probes: WatchProbe[];
  send: (text: string) => Promise<unknown>;
  heartbeat?: () => Promise<string[]> | string[];
  heartbeatHour?: number;
  timeZone?: string;
  now?: () => number;
  /** Expected time between ticks (the `start()` interval); default 60 s. */
  intervalMs?: number;
  /** Gap between two ticks that means the Mac was asleep; default max(5 × interval, 5 min). */
  sleepGapMs?: number;
  /** How long it must run normally after the last jump to count as awake; default max(3 × interval, 3 min). */
  settleMs?: number;
  /** Picks that arrived while asleep (they were read late). */
  backlog?: (fromMs: number, toMs: number) => Promise<number> | number;
}

interface ProbeState {
  since?: number;
  alerted: boolean;
  lastAlertAt?: number;
  last?: string;
}

export class Watchdog {
  private readonly state = new Map<string, ProbeState>();
  private lastHeartbeatDay?: string;
  private timer?: NodeJS.Timeout;
  private readonly now: () => number;
  private lastTickAt?: number;
  /** Open sleep episode: when it started (last tick before the first jump) and the last time a jump was seen (wake). */
  private sleep?: { from: number; wokeAt: number };

  private intervalMs: number;

  constructor(private readonly d: WatchdogDeps) {
    this.now = d.now ?? Date.now;
    this.intervalMs = d.intervalMs ?? 60_000;
  }


  private localParts(ms: number): { day: string; hour: number; time: string } {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: this.d.timeZone ?? 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms));
    const g = (t: string) => f.find((p) => p.type === t)?.value ?? '';
    return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) % 24, time: `${g('hour')}:${g('minute')}` };
  }

  /** «13/11 22:10» when the day differs from `ref`, else «22:10». */
  private when(ms: number, ref: number): string {
    const a = this.localParts(ms);
    return a.day === this.localParts(ref).day ? a.time : `${a.day.slice(8, 10)}/${a.day.slice(5, 7)} ${a.time}`;
  }

  /** True while the Mac is (or just was) asleep: probes are evaluated but nothing is said. Returns the 💤 message when it ends. */
  private async sleepCheck(now: number): Promise<{ asleep: boolean; message?: string }> {
    const last = this.lastTickAt;
    this.lastTickAt = now;
    const gap = last === undefined ? 0 : now - last;
    const sleepGap = this.d.sleepGapMs ?? Math.max(5 * this.intervalMs, 5 * 60_000);
    if (last !== undefined && gap >= sleepGap) {
      this.sleep = { from: this.sleep?.from ?? last, wokeAt: now };
      return { asleep: true };
    }
    if (!this.sleep) return { asleep: false };
    const settle = this.d.settleMs ?? Math.max(3 * this.intervalMs, 3 * 60_000);
    if (now - this.sleep.wokeAt < settle) return { asleep: true };
    const { from, wokeAt } = this.sleep;
    this.sleep = undefined;
    const n = this.d.backlog ? await Promise.resolve(this.d.backlog(from, wokeAt)).catch(() => undefined) : undefined;
    const late = n === undefined ? '' : n ? `; ${n} pick${n === 1 ? '' : 's'} quedaron atrasados` : '; no llegaron picks mientras tanto';
    return {
      asleep: false,
      message: `💤 <b>La Mac estuvo dormida</b> de ${this.when(from, wokeAt)} a ${this.when(wokeAt, from)}${late}.\n<i>Con la tapa cerrada y en batería la Mac se duerme y no hay alertas: déjala conectada a la corriente (o con la tapa abierta).</i>`,
    };
  }

  /** Lo que falla ahora mismo, con desde cuándo (para la señal de vida que lee la guardia externa). */
  problems(): Array<{ key: string; label: string; since: number; text: string }> {
    return this.d.probes.flatMap((p) => {
      const st = this.state.get(p.key);
      return st?.since !== undefined && st.last ? [{ key: p.key, label: p.label, since: st.since, text: st.last }] : [];
    });
  }

  /** One evaluation. Returns the messages sent (for tests). */
  async tick(): Promise<string[]> {
    const sent: string[] = [];
    const now = this.now();
    const sleep = await this.sleepCheck(now);
    if (sleep.message) sent.push(sleep.message);
    for (const p of this.d.probes) {
      const st = this.state.get(p.key) ?? { alerted: false };
      let problem: string | undefined;
      try {
        problem = await p.check();
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
      if (sleep.asleep) {
        // dormida: lo que se ve es el reloj que saltó, no una falla. La espera de gracia vuelve a contar al despertar; sin ⚠️ ni ✅.
        if (problem) this.state.set(p.key, { since: now, last: problem, alerted: false });
        else this.state.delete(p.key);
        continue;
      }
      if (problem) {
        st.since ??= now;
        st.last = problem;
        if (!st.alerted && now - st.since >= p.graceMs) {
          st.alerted = true;
          st.lastAlertAt = now;
          sent.push(`⚠️ <b>${p.label}</b> con problemas desde las ${this.localParts(st.since).time}: ${problem}`);
        } else if (st.alerted && p.repeatMs && st.lastAlertAt !== undefined && now - st.lastAlertAt >= p.repeatMs) {
          st.lastAlertAt = now;
          sent.push(`⚠️ <b>${p.label}</b> sigue con problemas (desde las ${this.when(st.since, now)}): ${problem}`);
        }
      } else {
        if (st.alerted) sent.push(`✅ <b>${p.label}</b> se recuperó (${this.localParts(now).time})`);
        st.since = undefined;
        st.alerted = false;
        st.lastAlertAt = undefined;
        st.last = undefined;
      }
      this.state.set(p.key, st);
    }
    if (this.d.heartbeat && this.d.heartbeatHour !== undefined) {
      const { day, hour } = this.localParts(now);
      if (hour === this.d.heartbeatHour && this.lastHeartbeatDay !== day) {
        this.lastHeartbeatDay = day;
        sent.push((await this.d.heartbeat()).join('\n'));
      }
    }
    for (const t of sent) await this.d.send(t).catch(() => undefined);
    return sent;
  }

  start(everyMs = this.intervalMs): void {
    this.stop();
    this.intervalMs = everyMs;
    this.lastTickAt = this.now();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

export function formatUptime(ms: number): string {
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
}

/** The cause of a failed read, said simply for the bot (the technical detail stays in the log). */
export function plainCause(error: string | undefined): string {
  const e = error ?? '';
  if (!e) return 'sin detalle';
  if (/\b403\b|cloudflare|acceso bloqueado|challenge/i.test(e)) return 'Cloudflare bloquea la lectura (403)';
  if (/\b429\b/.test(e)) return 'demasiadas consultas (429): la casa nos frena';
  if (/timeout|timed out|aborted/i.test(e)) return 'la casa no responde a tiempo';
  if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|network|socket/i.test(e)) return 'falla de red (¿internet de la Mac?)';
  if (/HTTP 5\d\d/.test(e)) return 'la casa tiene una falla de su lado (5xx)';
  return e.replace(/^\w*Error: /, '').slice(0, 100);
}

export interface HealthIssue {
  /** red = no hay alertas o no se cotiza; yellow = funciona a medias. */
  level: 'red' | 'yellow';
  text: string;
}

/**
 * Daily summary header: 🟢 only when nothing is failing. Before (2026-11-16) it said «🟢 QuantumBet sigue activo» with
 * «Navegador: no listo» and the Playdoit index 403 since the 10th a few lines below.
 */
export function heartbeatHeader(issues: HealthIssue[]): string[] {
  if (!issues.length) return ['🟢 <b>QuantumBet sigue activo</b>'];
  const red = issues.some((i) => i.level === 'red');
  const sorted = [...issues].sort((a, b) => Number(b.level === 'red') - Number(a.level === 'red'));
  return [red ? '🔴 <b>QuantumBet encendido, pero con fallas</b>' : '🟡 <b>QuantumBet activo, con avisos</b>', ...sorted.map((i) => `${i.level === 'red' ? '🔴' : '🟡'} ${i.text}`), ''];
}
