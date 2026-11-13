import clsx from 'clsx'

/** A colour token's current value (#rrggbb), as the theme has it now. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000000'
}

/** The light behind a page (the phone's): a still warm glow at the top, dimmer in the middle where
 * you read. It sits behind everything, so frosted panels
 * (`glass`) show it through. */
export function Ambience({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={clsx(
        'pointer-events-none fixed inset-0 -z-10 [mask-image:linear-gradient(to_bottom,black_8%,rgb(0_0_0/0.4)_40%,rgb(0_0_0/0.4)_70%,black)]',
        className,
      )}
    >
      <div className="ambience-still absolute inset-0" />
    </div>
  )
}
