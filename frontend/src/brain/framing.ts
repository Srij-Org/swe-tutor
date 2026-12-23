// Where the brain sits on each page. Kept apart from the scene so pages and tests can use it without
// loading three.js.
import type { Room } from './fit'
import type { Vec3 } from './layout'
import type { Framing } from './scene'

/** The half of the brain you're shown, side on: the one most of Today's labels are about, and the same one on every
 * page (stage.ts). */
export type Half = 'left' | 'right'
/** A way to see the brain from, given as it is for the left half. */
export const onHalf = (half: Half, [x, y, z]: Vec3): Vec3 => [half === 'left' ? x : -x, y, z]

/** Side on, the way a brain is drawn, from the left and a little above: its front faces right, toward the content.
 * Which way that is seen from, what it is aimed at, and how wide the brain is for its height, seen so. */
export const SIDE_FROM: Vec3 = [-1, 0.32, 0.08]
export const SIDE_LOOK: Vec3 = [0, -0.12, 0.02]
export const SIDE_SHAPE = 1.55

/** How long it takes from its place on one page to the next, and to turn round to its other half. */
export const GLIDE_MS = 500
export const TURN_MS = 1100

/** From here up the brain stands beside a page's column (Tailwind's `lg`); below, there is only room behind it. */
export const WIDE = 1024

/** A part of the window, as fractions of it. */
const part = (W: number, H: number, left: number, top: number, right: number, bottom: number): Room => ({
  left: W * left, top: H * top, right: W * right, bottom: H * bottom,
})
const side = (room: Room): Framing => ({ mode: 'side', room })

/** The boot: centre stage while it assembles, then it moves to the page's place. */
export const bootFraming = (W: number, H: number): Framing => side(part(W, H, 0.26, 0.18, 0.74, 0.68))

/** The boot, as fractions of its length: when each stage begins, so the checklist's lines (BootSequence)
 * and what the brain does (scene.ts) stay in step. The crust forms with `cortex` and the seams light with `recall`. */
export const BOOT_AT: Record<string, number> = { cortex: 0.04, recall: 0.36, cooling: 0.52 }

/** When each checklist line shows: a stage's line as its stage begins, the rest spread over what's left. */
export function bootTimes(keys: string[]): number[] {
  const rest = keys.filter((k) => !(k in BOOT_AT))
  const from = Math.max(0, ...keys.map((k) => BOOT_AT[k] ?? 0)) + 0.08
  return keys.map((k) => BOOT_AT[k] ?? from + ((1 - from - 0.05) * rest.indexOf(k)) / Math.max(1, rest.length))
}

/** Pages whose first screen is the brain beside a column (Today's plan, Progress's replay); scrolling
 * down their second layer draws it back. */
export const FORWARD = new Set(['/', '/progress'])

/** The rail's width (Rail.tsx) and the scrollbar's; the width of a page's text (PAGE, components/ui.tsx), which is
 * centred between them. */
const RAIL = 176
const SCROLLBAR = 8
const TEXT = 976
/** The brain in a corner keeps this far from the text and the window's edges, and isn't drawn smaller than this. */
const GAP = 14
const LEAST = 72

/** The bottom-right corner, right of the page's text (`wide`: of one with charts side by side): the brain about `share`
 * of the window wide, or as wide as fits there. */
function corner(W: number, H: number, share: number, wide = false): { room: Room; fits: boolean } {
  const right = W - SCROLLBAR - GAP
  const strip = (text: number) => right - GAP - (RAIL + (W - SCROLLBAR - RAIL + text) / 2)
  const width = Math.max(LEAST, Math.min(W * share, strip(TEXT)))
  const bottom = H - 20
  return { room: { left: right - width, top: bottom - width / SIDE_SHAPE, right, bottom }, fits: strip(wide ? TEXT + 128 : TEXT) >= width }
}

/** The brain's place on `path`, and how strongly it shows there. `room` is the space the page leaves it (BrainRoom), on
 * the pages that have it forward. */
export function framingFor(path: string, W: number, H: number, room: Room | null = null): { framing: Framing; opacity: number } {
  if (FORWARD.has(path) && W < WIDE) return { framing: side(part(W, H, 0.1, 0.13, 0.9, 0.58)), opacity: 0.3 } // dim, behind the column
  if (FORWARD.has(path) && room) return { framing: side(room), opacity: 1 }
  // Every other page (and one of those that didn't load): small, in the corner. An application's page: larger, with the
  // topics its interviews ask lit. The flat graph takes the whole window.
  const [share, strong] = /^\/interviews\/\d+$/.test(path) ? [0.17, 0.8] : [0.1, 0.55]
  const { room: at, fits } = corner(W, H, share, path === '/progress/memory')
  return { framing: side(at), opacity: fits && path !== '/map' ? strong : 0 }
}
