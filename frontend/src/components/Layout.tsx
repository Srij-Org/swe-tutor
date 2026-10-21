import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { api, type StatusData, type Today } from '../api'
import { CommandPalette } from './CommandPalette'
import { NAV } from './nav'
import { Ring, StreakFlame } from './ui'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function Layout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: 60_000 })
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get<Today>('/today') })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const location = useLocation()
  const s = status.data
  const t = today.data
  const weekFrac = t?.weekly_target_minutes ? t.minutes_this_week / t.weekly_target_minutes : 0
  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-surface/80 px-3 py-5 backdrop-blur max-md:w-16">
        <div className="mb-5 flex items-center gap-2.5 px-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-linear-to-br from-accent to-[color-mix(in_oklab,var(--accent)_55%,#ec4899)] shadow-accent">
            <svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden>
              <path d="M7 22l6-12 5 8 2.5-3.5L25 22" fill="none" stroke="white" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="font-semibold tracking-tight max-md:hidden">SWE Tutor</span>
        </div>
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-bg px-3 py-1.5 text-sm text-muted shadow-card transition-colors hover:border-accent/50 hover:text-text max-md:justify-center max-md:px-0"
          title="Jump to a page or topic"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="flex-1 text-left max-md:hidden">Search</span>
          <span className="flex gap-0.5 max-md:hidden">
            <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
            <kbd>K</kbd>
          </span>
        </button>
        <nav className="flex flex-col gap-1">
          {NAV.map(({ to, label, icon: Icon, tone }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'group relative flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm font-medium transition-colors',
                  `tone-${tone}`,
                  isActive ? 'bg-tone-soft text-text' : 'text-muted hover:bg-surface-2 hover:text-text',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={clsx(
                      'absolute top-1/2 -left-3 h-5 w-1 -translate-y-1/2 rounded-r-full bg-tone transition-all duration-300 ease-bounce',
                      isActive ? 'scale-y-100 opacity-100' : 'scale-y-0 opacity-0',
                    )}
                  />
                  <span
                    className={clsx(
                      'grid h-7 w-7 shrink-0 place-items-center rounded-md transition-all duration-200 ease-bounce group-hover:scale-110',
                      isActive ? 'bg-linear-to-br from-[color-mix(in_oklab,var(--tone)_70%,white)] to-tone text-surface shadow-[0_4px_12px_-4px_var(--tone)]' : 'text-tone',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="max-md:hidden">{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-2 text-xs text-muted max-md:hidden">
          {t && t.onboarded && (
            <NavLink
              to="/progress"
              className="flex items-center gap-3 rounded-lg border border-border bg-bg p-2.5 shadow-card transition-colors hover:border-accent/40"
              title={`${t.minutes_this_week} of ${t.weekly_target_minutes} min this week`}
            >
              <Ring value={weekFrac} size={38} stroke={4} tone={weekFrac >= 1 ? 'good' : 'accent'} label="Weekly target">
                <StreakFlame lit={t.minutes_today > 0} className="h-4 w-4" />
              </Ring>
              <span className="min-w-0">
                <span className="block font-semibold text-text">
                  {t.streak}-day streak
                </span>
                <span className="block">
                  {t.minutes_this_week}/{t.weekly_target_minutes} min this week
                </span>
              </span>
            </NavLink>
          )}
          {s && (
            <>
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
              <p>${s.budget.spent.toFixed(2)} spent this month</p>
            </>
          )}
        </div>
      </aside>
      <main className="page-backdrop min-w-0 flex-1 overflow-y-auto">
        <div key={location.pathname} className="h-full animate-page-in">
          <Outlet />
        </div>
      </main>
      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} />
    </div>
  )
}
