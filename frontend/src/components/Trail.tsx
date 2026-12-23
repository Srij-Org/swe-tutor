import clsx from 'clsx'
import { Link } from 'react-router'
import { useHere } from '../title'

/** Where you are, in the header: Map / Databases / Indexes, each step but the last a way back up. In a narrow window the
 * steps in the middle go first. */
export function Trail() {
  const { trail } = useHere()
  if (!trail.length) return null
  return (
    <nav aria-label="Where you are" className="min-w-0 text-sm max-sm:hidden">
      <ol className="flex min-w-0 items-center gap-2">
        {trail.map((step, i) => {
          const last = i === trail.length - 1
          return (
            <li key={i} className={clsx('flex min-w-0 items-center gap-2', !last && 'shrink-[3]', i > 0 && !last && 'max-lg:hidden')}>
              <span className="text-faint" aria-hidden>/</span>
              {last ? (
                <span aria-current="page" className="truncate">{step.label}</span>
              ) : (
                <Link to={step.to} className="truncate text-muted transition-colors duration-150 hover:text-text">
                  {step.label}
                </Link>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
