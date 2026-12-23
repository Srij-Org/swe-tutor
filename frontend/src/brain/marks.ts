// The topics' marks: which can be seen from where you are, and which one a click or the pointer is on. Pure (no
// three.js), so it is tested on its own. scene.ts draws by the same rules, so what shows is what a click finds.
import { cerebrum, cerebrumNormal, struck, type Vec3 } from './layout'

/** How square on to you the surface must be for a mark there to show: marks fade out just before the brain's edge. */
export const FACING = { gone: 0.02, full: 0.16 }
/** A mark shows unless the brain is in front of it by more than this: more than the height of a fold, so the one it
 * stands on never cuts into it. */
export const BEHIND = 0.07

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

/** Whether the spot `at` on the brain, whose surface faces `out`, can be seen from `eye`: it faces that way (by
 * `facing` or more), and no other part of the brain is in front of it. */
export function inView(eye: Vec3, at: Vec3, out: Vec3, facing = (FACING.gone + FACING.full) / 2): boolean {
  const way = unit(minus(at, eye))
  if (-dot(way, out) < facing) return false
  const hit = struck(eye, way)
  return !hit || Math.hypot(...minus(cerebrum(hit, false), eye)) > Math.hypot(...minus(at, eye)) - BEHIND
}

/** Which of some topics (their directions, the best first) the line from a label ends on, seen from `eye`: the first
 * that's in clear view, or -1. */
const leadIn = (eye: Vec3, dirs: Vec3[]) => dirs.findIndex((d) => inView(eye, cerebrum(d, false), cerebrumNormal(d), 2 * FACING.full))

/** How many labels (each, the topics it's about) have one to end on, seen from `eye`. */
export const leads = (eye: Vec3, labels: Vec3[][]) => labels.filter((dirs) => leadIn(eye, dirs) >= 0).length

/** Where the line from a label ends, seen from `eye`: on the topic that `leadIn` gives, the `n`th; or, if that's none
 * (-1), at the brain's edge below the first. */
export function leadTo(eye: Vec3, dirs: Vec3[]): { n: number; at: Vec3 } {
  const n = leadIn(eye, dirs)
  if (n >= 0) return { n, at: cerebrum(dirs[n], false) }
  // Up from under the brain until it is in the way.
  const [x, y, z] = cerebrum(dirs[0], false)
  const meets = (drop: number) => struck(eye, unit(minus([x, y - drop, z], eye)))
  let clear = 1.4
  let drop = clear
  while (drop > 0 && !meets(drop)) {
    clear = drop
    drop -= 0.04
  }
  for (let i = 0; i < 5; i++) {
    const half = (clear + drop) / 2
    if (meets(half)) drop = half
    else clear = half
  }
  return { n, at: cerebrum(meets(drop) ?? dirs[0], false) }
}

/** Which ways to try looking at a spot from, best first: `ideal`, round to straight out from its surface, then
 * leaning off that on every side. (A spot tucked under another part of the brain can't be seen from most of them.) */
export function waysToSee(ideal: Vec3, out: Vec3): Vec3[] {
  const ways = [0, 0.25, 0.5, 0.75, 1].map((t) => unit([0, 1, 2].map((k) => ideal[k] * (1 - t) + out[k] * t) as Vec3))
  const side = unit(Math.abs(out[1]) < 0.9 ? [out[2], 0, -out[0]] : [0, out[2], -out[1]])
  const up: Vec3 = [out[1] * side[2] - out[2] * side[1], out[2] * side[0] - out[0] * side[2], out[0] * side[1] - out[1] * side[0]]
  for (const lean of [0.4, 0.8, 1.2])
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2
      const off = [0, 1, 2].map((i) => side[i] * Math.cos(a) + up[i] * Math.sin(a))
      ways.push([0, 1, 2].map((i) => out[i] * Math.cos(lean) + off[i] * Math.sin(lean)) as Vec3)
    }
  return ways
}

/** Which way to see the brain from so that as many of these spots as can be are in clear view at once: as square on as
 * they come, and no farther round from `resting` than that takes. */
export function facing(spots: { at: Vec3; out: Vec3 }[], resting: Vec3, eyeAt: (from: Vec3) => Vec3): Vec3 {
  const home = unit(resting)
  let best = home
  let most = -Infinity
  const consider = (way: Vec3) => {
    const eye = eyeAt(way)
    let score = 0.35 * dot(way, home)
    for (const { at, out } of spots) if (inView(eye, at, out, 2 * FACING.full)) score += 1 - dot(unit(minus(at, eye)), out) / 2
    if (score <= most + 1e-9) return
    most = score
    best = way
  }
  consider(home)
  // From a little below its middle to well above it, all the way round: never from underneath or straight down.
  for (const up of [-0.05, 0.2, 0.45, 0.7, 0.95])
    for (let k = 0; k < 24; k++) {
      const round = (k / 24) * 2 * Math.PI
      consider([Math.cos(up) * Math.sin(round), Math.sin(up), Math.cos(up) * Math.cos(round)])
    }
  return best
}

/** Where a mark is on the window, and whether its topic has been begun (a disc in its heat, not a speck). */
export type Mark = { x: number; y: number; lit: boolean }

/** The mark nearest a point, within `reach` px, that `seen` says can be seen, as its place in the list; -1 for none.
 * A begun one wins over a speck beside it. */
export function nearestMark(marks: Mark[], x: number, y: number, reach: number, seen: (i: number) => boolean): number {
  let best = -1
  let bestD = reach * reach
  marks.forEach((m, i) => {
    const d = ((m.x - x) ** 2 + (m.y - y) ** 2) * (m.lit ? 1 : 1.8)
    if (d >= bestD || !seen(i)) return
    bestD = d
    best = i
  })
  return best
}
