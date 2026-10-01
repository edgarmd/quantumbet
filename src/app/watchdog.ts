/**
 * 24/7 watchdog: when nobody is at the computer, the bot is the only way to know the system is alive.
 *   - alerts ONCE when a component stays unhealthy (Telegram reading, Playdoit page), and again when it
 *     recovers — never a message per check;
 *   - a daily "sigo activo" heartbeat at `heartbeatHour` (local time) with uptime and what was read.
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
}

export interface WatchdogDeps {
  probes: WatchProbe[];
  send: (text: string) => Promise<unknown>;
  heartbeat?: () => Promise<string[]> | string[];
  heartbeatHour?: number;
  timeZone?: string;
  now?: () => number;
}

interface ProbeState {
  since?: number;
  alerted: boolean;
  last?: string;
}

export class Watchdog {
  private readonly state = new Map<string, ProbeState>();
  private lastHeartbeatDay?: string;
  private timer?: NodeJS.Timeout;
  private readonly now: () => number;

  constructor(private readonly d: WatchdogDeps) {
    this.now = d.now ?? Date.now;
  }

  private localParts(ms: number): { day: string; hour: number; time: string } {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: this.d.timeZone ?? 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms));
    const g = (t: string) => f.find((p) => p.type === t)?.value ?? '';
    return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) % 24, time: `${g('hour')}:${g('minute')}` };
  }

  /** One evaluation. Returns the messages sent (for tests). */
  async tick(): Promise<string[]> {
    const sent: string[] = [];
    const now = this.now();
    for (const p of this.d.probes) {
      const st = this.state.get(p.key) ?? { alerted: false };
      let problem: string | undefined;
      try {
        problem = await p.check();
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
      if (problem) {
        st.since ??= now;
        st.last = problem;
        if (!st.alerted && now - st.since >= p.graceMs) {
          st.alerted = true;
          sent.push(`⚠️ <b>${p.label}</b> con problemas desde las ${this.localParts(st.since).time}: ${problem}`);
        }
      } else {
        if (st.alerted) sent.push(`✅ <b>${p.label}</b> se recuperó (${this.localParts(now).time})`);
        st.since = undefined;
        st.alerted = false;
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

  start(everyMs = 60_000): void {
    this.timer = setInterval(() => void this.tick().catch(() => undefined), everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

export function formatUptime(ms: number): string {
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
}
