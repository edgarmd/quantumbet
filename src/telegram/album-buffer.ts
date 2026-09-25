/**
 * Groups the messages of a Telegram album (same grouped_id) into one unit.
 * Instead of betbot's fixed 2.5 s sleep: flush `debounceMs` after the LAST part arrives
 * (albums arrive within a few ms), with `maxWaitMs` as a hard cap.
 */
export interface AlbumPart<T> {
  groupId: string;
  item: T;
}

export class AlbumBuffer<T> {
  private groups = new Map<string, { items: T[]; timer: NodeJS.Timeout; first: number }>();

  constructor(private readonly onFlush: (groupId: string, items: T[]) => void, private readonly debounceMs = 500, private readonly maxWaitMs = 2500) {}

  add(groupId: string, item: T): void {
    const g = this.groups.get(groupId);
    const now = Date.now();
    if (!g) {
      this.groups.set(groupId, { items: [item], first: now, timer: setTimeout(() => this.flush(groupId), this.debounceMs) });
      return;
    }
    g.items.push(item);
    clearTimeout(g.timer);
    const wait = Math.max(0, Math.min(this.debounceMs, this.maxWaitMs - (now - g.first)));
    g.timer = setTimeout(() => this.flush(groupId), wait);
  }

  flush(groupId: string): void {
    const g = this.groups.get(groupId);
    if (!g) return;
    clearTimeout(g.timer);
    this.groups.delete(groupId);
    this.onFlush(groupId, g.items);
  }

  flushAll(): void {
    for (const id of [...this.groups.keys()]) this.flush(id);
  }

  get size(): number {
    return this.groups.size;
  }
}
