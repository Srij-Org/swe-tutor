// Where the brain sits on each page. Kept apart from the scene so pages and tests can use it without
// loading three.js.
import type { Framing } from './scene'

/** Today on a wide window: brain forward, its front reaching under the plan on the right. */
const TODAY: Framing = { mode: 'side', centreX: 0.36, centreY: 0.53, distance: 4.4 }
/** Today on a narrow window: centred and dim, behind the plan. */
const TODAY_NARROW: Framing = { mode: 'side', centreX: 0.5, centreY: 0.42, distance: 5 }
/** Every other page: a small glyph in the bottom-right corner. */
const GLYPH: Framing = { mode: 'side', centreX: 0.93, centreY: 0.9, distance: 4.4 }
/** The Map: the whole window, free to turn. */
export const ORBIT: Framing = { mode: 'orbit', centreX: 0.5, distance: 5.4 }
/** The boot: centre stage while it assembles, then it moves to the page's place. */
export const BOOT: Framing = { mode: 'side', centreX: 0.5, centreY: 0.5, distance: 4.6 }

export const WIDE = 1024

/** The brain's framing on `path`, and how strongly it shows there. */
export function framingFor(path: string, width: number): { framing: Framing; opacity: number } {
  if (path === '/') return width >= WIDE ? { framing: TODAY, opacity: 1 } : { framing: TODAY_NARROW, opacity: 0.3 }
  return { framing: GLYPH, opacity: 0.55 }
}
