// Tabs that are pages: each a link with its own address, so Back, bookmarks and ⌘K reach them.
import clsx from 'clsx'
import { NavLink } from 'react-router'

/** `wide` lines the tabs up with a PAGE_WIDE page; otherwise with PAGE. On a narrow window they scroll sideways. */
export function PageTabs({ label, tabs, wide = false }: { label: string; tabs: { to: string; label: string; end?: boolean }[]; wide?: boolean }) {
  return (
    <nav aria-label={label} className={clsx('mx-auto border-b border-border px-6 pt-6', wide ? 'max-w-6xl' : 'max-w-5xl')}>
      {/* Pulled 1px over the border, so the picked tab's underline covers it. */}
      <div className="-mb-px flex gap-1 overflow-x-auto">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) =>
              clsx(
                'shrink-0 border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors duration-150',
                isActive ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}
