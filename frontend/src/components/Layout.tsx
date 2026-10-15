import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { BarChart3, BookOpen, FolderKanban, Home, Map, Settings, TrendingUp } from 'lucide-react'
import { NavLink, Outlet } from 'react-router'
import { api, type StatusData } from '../api'

const NAV = [
  { to: '/', label: 'Today', icon: Home },
  { to: '/map', label: 'Map', icon: Map },
  { to: '/library', label: 'Library', icon: BookOpen },
  { to: '/projects', label: 'Projects', icon: FolderKanban },
  { to: '/progress', label: 'Progress', icon: TrendingUp },
  { to: '/stats', label: 'Stats', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
]

export function Layout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: 60_000 })
  const s = status.data
  return (
    <div className="flex h-full">
      <aside className="flex w-52 shrink-0 flex-col border-r border-border bg-surface px-3 py-5 max-md:w-16">
        <div className="mb-6 flex items-center gap-2 px-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold tracking-tight max-md:hidden">SWE Tutor</span>
        </div>
        <nav className="flex flex-col gap-1">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-text',
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="max-md:hidden">{label}</span>
            </NavLink>
          ))}
        </nav>
        {s && (
          <div className="mt-auto space-y-2 px-2 text-xs text-muted max-md:hidden">
            {!s.api_key && <p className="rounded-md bg-warn-soft p-2 text-warn">No API key. See Settings.</p>}
            {s.vault_error && (
              <NavLink to="/settings" className="block rounded-md bg-warn-soft p-2 text-warn" title={s.vault_error}>
                Obsidian notes aren't updating. See Settings.
              </NavLink>
            )}
            {s.budget.warn && (
              <p className={clsx('rounded-md p-2', s.budget.exceeded ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn')}>
                {s.budget.exceeded ? 'Monthly budget reached' : 'Budget 80% used'}: ${s.budget.spent.toFixed(2)} of $
                {s.budget.budget.toFixed(0)}
              </p>
            )}
            <p>
              ${s.budget.spent.toFixed(2)} spent this month
            </p>
          </div>
        )}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  )
}
