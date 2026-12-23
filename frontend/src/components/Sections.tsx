// A page in sections (Settings, Plan): one at a time, beside a menu of them. Each has its own address (nav.ts), so a
// message, a link or ⌘K opens the right one, and Back returns to it.
import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Navigate, NavLink, useParams } from 'react-router'
import type { Section } from './nav'
import { PAGE, PageHeader, PageIn } from './ui'

const nameOf = (s: Section) => s.to.split('/').at(-1)!

export function SectionsPage({ title, icon, subtitle, sections, parts, marks }: {
  title: string
  icon: Section['icon']
  subtitle: ReactNode
  sections: Section[]
  /** What each shows, by the end of its address. */
  parts: Record<string, ComponentType>
  /** The ones that need you, by address, and how badly. */
  marks?: Map<string, 'warn' | 'bad'>
}) {
  const { section } = useParams()
  const here = sections.find((s) => nameOf(s) === section)
  const [open, setOpen] = useState(false) // the page is up: from now on only the section comes in
  useEffect(() => setOpen(true), [])
  // Where the menu is a row wider than the window, the one you're on is brought into it.
  const menu = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const row = menu.current
    const on = row?.querySelector<HTMLElement>('[aria-current]')
    if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2
  }, [here])
  if (!here) return <Navigate to={sections[0].to} replace />
  const Part = parts[nameOf(here)]
  return (
    <div className={PAGE}>
      <PageHeader icon={icon} title={title} subtitle={subtitle} />
      <div className="items-start gap-10 md:grid md:grid-cols-[11rem_minmax(0,1fr)]">
        <nav ref={menu} aria-label={`${title} sections`} className="relative max-md:-mx-6 max-md:mb-6 max-md:overflow-x-auto md:sticky md:top-8 md:border-l md:border-border">
          {/* Over the line beside it (or under it), which the one you're on covers. */}
          <ul className="max-md:flex max-md:w-max max-md:min-w-full max-md:border-b max-md:border-border max-md:px-6 md:-ml-px">
            {sections.map((s) => {
              const mark = marks?.get(s.to)
              return (
                <li key={s.to} className="max-md:-mb-px">
                  <NavLink
                    to={s.to}
                    className={({ isActive }) =>
                      clsx(
                        'relative flex items-center gap-2.5 px-3 py-2 text-sm whitespace-nowrap transition-colors duration-150 max-md:border-b-2 md:border-l-2',
                        isActive ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text',
                      )
                    }
                  >
                    {s.label}
                    {mark && ( // (in a row, on the label's corner: it comes later than the rest, and would push the others along)
                      <span className={clsx('ml-auto h-1.5 w-1.5 shrink-0 rounded-full max-md:absolute max-md:top-2 max-md:right-1', mark === 'bad' ? 'bg-bad' : 'bg-warn')}>
                        <span className="sr-only">: needs you</span>
                      </span>
                    )}
                  </NavLink>
                </li>
              )
            })}
          </ul>
        </nav>
        <PageIn key={here.to} still={!open} className="min-w-0 space-y-6">
          <Part />
        </PageIn>
      </div>
    </div>
  )
}
