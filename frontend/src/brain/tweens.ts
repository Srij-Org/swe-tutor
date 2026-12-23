// The brain's movements under way: each runs from 0 to 1 over its time. Pure (no three.js), so it is tested on its own.

type Tween = { start: number; ms: number; set: (t: number) => void; done?: () => void; key?: string }

/** A frame later than this after the last counts as no later (ms). A page that keeps the window busy as it opens holds
 * the brain up on its way there, rather than have it skip the way. */
const LATE = 50

export class Tweens {
  private all: Tween[] = []
  /** The time they keep: it passes only as frames are drawn. */
  private clock = 0
  private last: number | null = null
  /** Fewer animations: everything goes straight to its end. */
  still = false

  get running(): boolean {
    return this.all.length > 0
  }
  has(key: string): boolean {
    return this.all.some((t) => t.key === key)
  }

  /** Start one, in place of any under way with the same `key` (a new flight takes over from the last one). */
  start(ms: number, set: Tween['set'], { key, done }: Pick<Tween, 'key' | 'done'> = {}) {
    if (key) this.drop(key)
    const t = { start: this.clock, ms, set, done, key }
    if (this.still || ms <= 0) this.end(t)
    else this.all.push(t)
  }

  /** Leave one where it has got to. */
  drop(key: string) {
    this.all = this.all.filter((t) => t.key !== key)
  }

  /** Take one straight to its end. */
  finish(key: string) {
    this.all.filter((t) => t.key === key).forEach((t) => this.end(t))
  }

  /** Move them all on, for a frame drawn `now`. One started while this runs (as another ends, say) waits for the next. */
  step(now = performance.now()) {
    this.clock += this.last === null ? 0 : Math.min(LATE, now - this.last)
    for (const t of [...this.all]) {
      if (!this.all.includes(t)) continue // one that has just started took its place
      const k = (this.clock - t.start) / t.ms
      if (k < 1) t.set(k)
      else this.end(t)
    }
    this.last = this.running ? now : null // (it stops between movements)
  }

  private end(t: Tween) {
    t.set(1)
    this.all = this.all.filter((x) => x !== t) // before `done`, which may start another
    t.done?.()
  }
}
