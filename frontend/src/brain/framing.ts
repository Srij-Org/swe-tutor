// Where the brain sits on each page. Kept apart from the scene so pages and tests can use it without
// loading three.js.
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

export const WIDE = 1024

/** Pages whose first screen is the brain beside a column (Today's plan, Progress's replay); scrolling
 * down their second layer draws it back. */
export const FORWARD = new Set(['/', '/progress'])

/** The brain's framing on `path`, and how strongly it shows there. */
export function framingFor(path: string, width: number): { framing: Framing; opacity: number } {
  if (FORWARD.has(path)) return width >= WIDE ? { framing: TODAY, opacity: 1 } : { framing: TODAY_NARROW, opacity: 0.3 }
  if (/^\/interviews\/\d+$/.test(path) && width >= WIDE) return { framing: APPLICATION, opacity: 0.8 }
  return { framing: GLYPH, opacity: 0.55 }
}
