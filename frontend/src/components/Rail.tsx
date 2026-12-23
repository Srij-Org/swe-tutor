// The rail: every page, always in view (hidden navigation is found far less often: Nielsen Norman
// Group's study of desktop sites), and the only list of them; ⌘K searches them and the number keys
// jump to them. Icons only on narrower windows (still there at the narrowest: with no menu it is the
// way around); the phone build has its own tabs.
import clsx from 'clsx'
import { Link, useLocation } from 'react-router'
import { placeAt, useNav } from './nav'

// Icons only: the page's name shows beside its icon on hover or keyboard focus (to the side, where a Tip
// can't go). Drawn from data-label with empty alt text, so it adds nothing to the link's text or name.
const SIDE_LABEL = clsx(
  'after:pointer-events-none after:absolute after:top-1/2 after:left-full after:z-40 after:ml-2 after:hidden after:-translate-y-1/2',
  'after:border after:border-border-strong after:bg-surface after:px-2 after:py-1 after:text-xs after:whitespace-nowrap after:text-text after:shadow-lift',
  "after:content-[attr(data-label)_/_''] max-lg:hover:after:block max-lg:focus-visible:after:block",
)
const ITEM = 'flex items-center gap-3 border-l-2 px-4 py-2.5 text-sm transition-colors duration-150 max-lg:justify-center max-lg:px-0'

export function Rail() {
  const { pathname } = useLocation()
  const nav = useNav()
  const under = placeAt(pathname).trail[0]?.to
  const item = (active: boolean) =>
    clsx(ITEM, active ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text')
  return (
    <nav aria-label="Main" className="relative z-20 flex w-44 shrink-0 flex-col border-r border-border bg-bg py-3 max-lg:w-14">
      {nav.map((r, i) => {
        const active = r.to === under
        return (
          <Link
            key={r.to}
            to={r.to}
            aria-current={active ? 'page' : undefined}
            className={clsx(item(active), 'relative', SIDE_LABEL, i === nav.length - 1 && 'mt-auto')}
            data-label={r.label}
          >
            <r.icon className="h-4 w-4 shrink-0" aria-hidden />
            <span className="max-lg:sr-only">{r.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
