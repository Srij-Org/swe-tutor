// The rail: the five places you go most, always in view (hidden navigation is found far less
// often: Nielsen Norman Group's study of desktop sites). Everything else stays in the menu (M, 1-9)
// and the palette (⌘K). Icons only on narrower windows; the phone has its own tabs.
import clsx from 'clsx'
import { Briefcase, Dumbbell, Home, Map, Settings, TrendingUp } from 'lucide-react'
import { Link, useLocation } from 'react-router'

export const RAIL = [
  { to: '/', label: 'Today', icon: Home, match: (p: string) => p === '/' },
  { to: '/map', label: 'Map', icon: Map, match: (p: string) => p.startsWith('/map') || p.startsWith('/topic/') },
  { to: '/practice/library', label: 'Practice', icon: Dumbbell,
    match: (p: string) => p.startsWith('/practice') || p.startsWith('/codebases/') },
  { to: '/progress', label: 'Progress', icon: TrendingUp, match: (p: string) => p.startsWith('/progress') },
  { to: '/interviews', label: 'Interviews', icon: Briefcase, match: (p: string) => p.startsWith('/interviews') },
]

const ITEM = 'flex items-center gap-3 border-l-2 px-4 py-2.5 text-sm transition-colors duration-150 max-lg:justify-center max-lg:px-0'

export function Rail() {
  const { pathname } = useLocation()
  const item = (active: boolean) =>
    clsx(ITEM, active ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text')
  return (
    <nav aria-label="Main" className="vt-frame relative z-20 flex w-44 shrink-0 flex-col border-r border-border bg-bg py-3 max-lg:w-14 max-sm:hidden">
      {RAIL.map((r) => {
        const active = r.match(pathname)
        return (
          <Link key={r.to} to={r.to} aria-current={active ? 'page' : undefined} className={item(active)} title={r.label}>
            <r.icon className="h-4 w-4 shrink-0" aria-hidden />
            <span className="max-lg:sr-only">{r.label}</span>
          </Link>
        )
      })}
      <Link to="/settings" aria-current={pathname.startsWith('/settings') ? 'page' : undefined}
        className={clsx(item(pathname.startsWith('/settings')), 'mt-auto')} title="Settings">
        <Settings className="h-4 w-4 shrink-0" aria-hidden />
        <span className="max-lg:sr-only">Settings</span>
      </Link>
    </nav>
  )
}
