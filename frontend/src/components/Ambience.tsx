import clsx from 'clsx'
import type { CSSProperties } from 'react'
import type { Tone } from './tones'

/** Each page hue's companion: the second colour in its light. */
const COMPANION: Record<Tone, Tone> = {
  indigo: 'violet',
  violet: 'fuchsia',
  sky: 'indigo',
  teal: 'sky',
  emerald: 'teal',
  amber: 'rose',
  rose: 'fuchsia',
  fuchsia: 'violet',
  slate: 'indigo',
}

/** A colour token's current value (#rrggbb), as the theme has it now. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000000'
}

/** The light behind a page (the phone's): a still glow of the page's hue at the top, and a warm one
 * at the bottom, dimmer in the middle where you read. It sits behind everything, so frosted panels
 * (`glass`) show it through. */
export function Ambience({ tone, className }: { tone: Tone; className?: string }) {
  return (
    <div
      aria-hidden
      className={clsx(
        'pointer-events-none fixed inset-0 -z-10 [mask-image:linear-gradient(to_bottom,black_8%,rgb(0_0_0/0.4)_40%,rgb(0_0_0/0.4)_70%,black)]',
        className,
      )}
      style={{ '--amb-a': `var(--hue-${tone})`, '--amb-b': `var(--hue-${COMPANION[tone]})` } as CSSProperties}
    >
      <div className="ambience-still absolute inset-0" />
    </div>
  )
}
