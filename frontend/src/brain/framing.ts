// Where the brain sits on each page. Kept apart from the scene so pages and tests can use it without
// loading three.js.
import type { Vec3 } from './layout'
import type { Framing } from './scene'

/** Today (and Progress) on a wide window: brain forward, its front reaching under the column on the right. */
const TODAY: Framing = { mode: 'side', centreX: 0.36, centreY: 0.53, distance: 4.4 }
/** Today on a narrow window: centred and dim, behind the plan. */
const TODAY_NARROW: Framing = { mode: 'side', centreX: 0.5, centreY: 0.42, distance: 5 }
/** Every other page: a small glyph in the bottom-right corner. */
const GLYPH: Framing = { mode: 'side', centreX: 0.93, centreY: 0.9, distance: 4.4 }
/** An interview application's page: larger in the corner, with the topics its interviews ask lit. */
const APPLICATION: Framing = { mode: 'side', centreX: 0.86, centreY: 0.78, distance: 5.2 }
/** The Map: the whole window, free to turn. */
export const ORBIT: Framing = { mode: 'orbit', centreX: 0.5, distance: 5.4 }
/** A session's end: the brain above the recap, where what you learned ignites. */
export const IGNITE: Framing = { mode: 'side', centreX: 0.5, centreY: 0.31, distance: 6.4 }
/** The boot: centre stage while it assembles, then it moves to the page's place. */
export const BOOT: Framing = { mode: 'side', centreX: 0.5, centreY: 0.5, distance: 4.6 }

/** Side on, the way a brain is drawn, from the left and a little above: its front faces right, toward the content.
 * What a side view is aimed at, and where it is looked at from, `distance` away. */
export const SIDE_LOOK: Vec3 = [0, -0.12, 0.02]
export function sideEye(distance: number): Vec3 {
  const from: Vec3 = [-1, 0.32, 0.08]
  return [0, 1, 2].map((k) => SIDE_LOOK[k] + (from[k] / Math.hypot(...from)) * distance) as Vec3
}

export const WIDE = 1024

/** The boot, as fractions of its length: when each stage begins, so the checklist's lines (BootSequence)
 * and what the brain does (scene.ts) stay in step. The crust forms with `cortex`, the fibres draw in
 * with `wiring`, the seams light with `recall`. */
export const BOOT_AT: Record<string, number> = { cortex: 0.04, wiring: 0.24, recall: 0.42, cooling: 0.56 }

/** When each checklist line shows: a stage's line as its stage begins, the rest spread over what's left. */
export function bootTimes(keys: string[]): number[] {
  const rest = keys.filter((k) => !(k in BOOT_AT))
  const from = Math.max(0, ...keys.map((k) => BOOT_AT[k] ?? 0)) + 0.08
  return keys.map((k) => BOOT_AT[k] ?? from + ((1 - from - 0.05) * rest.indexOf(k)) / Math.max(1, rest.length))
}

/** Pages whose first screen is the brain beside a column (Today's plan, Progress's replay); scrolling
 * down their second layer draws it back. */
export const FORWARD = new Set(['/', '/progress'])

/** The brain's framing on `path`, and how strongly it shows there. */
export function framingFor(path: string, width: number): { framing: Framing; opacity: number } {
  if (FORWARD.has(path)) return width >= WIDE ? { framing: TODAY, opacity: 1 } : { framing: TODAY_NARROW, opacity: 0.3 }
  if (/^\/interviews\/\d+$/.test(path) && width >= WIDE) return { framing: APPLICATION, opacity: 0.8 }
  return { framing: GLYPH, opacity: 0.55 }
}
