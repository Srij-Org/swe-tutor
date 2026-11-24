// Tabs that are pages: each a link with its own address, so Back, bookmarks and the menu's keys work.
import clsx from 'clsx'
import { NavLink } from 'react-router'

export function PageTabs({ label, tabs }: { label: string; tabs: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav aria-label={label} className="mx-auto flex max-w-6xl gap-1 border-b border-border px-6 pt-6">
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.end}
          className={({ isActive }) =>
            clsx(
              '-mb-px border-b-2 px-3 py-2 text-sm transition-colors duration-150',
              isActive ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text',
            )
          }
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  )
}
