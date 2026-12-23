import type { ComponentProps } from 'react'
import { useKept } from '../kept'

/** A page's `<details>`, which Back finds as you left it (one that always starts shut also leaves the page too short to
 * scroll back to your place). `name` tells it from the page's other folds; `open` is how it starts. */
export function Fold({ name, open = false, ...rest }: ComponentProps<'details'> & { name: string }) {
  const [shown, setShown] = useKept(`fold ${name}`, open)
  return <details {...rest} open={shown} onToggle={(e) => setShown(e.currentTarget.open)} />
}
