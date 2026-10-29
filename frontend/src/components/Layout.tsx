import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { api, type StatusData, type Today } from '../api'
import { Ambience } from './Ambience'
import { CommandPalette } from './CommandPalette'
import { NAV } from './nav'
import type { Tone } from './tones'
import { canMorph } from '../transitions'
import { Logo, Odometer, Ring, StreakFlame } from './ui'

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
      {/* Moving embers on Today only (seen once a sitting); other pages keep the same light, still. */}
      <Ambience tone={pageTone(location.pathname)} pointer live={location.pathname === '/'} />
      <aside className="glass vt-sidebar flex w-56 shrink-0 flex-col border-r px-3 py-5 max-md:w-16">
        <div className="mb-5 flex items-center gap-2.5 px-2">
          <Logo size={32} />
          <span className="font-semibold tracking-tight max-md:hidden">SWE Tutor</span>
        </div>
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="mb-4 flex h-8 items-center gap-2 rounded-md border border-border bg-surface px-2.5 text-[13px] text-muted transition-colors duration-150 hover:border-[color-mix(in_oklab,var(--border)_55%,var(--muted))] hover:text-text max-md:justify-center max-md:px-0"
          title="Jump to a page or topic"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="flex-1 text-left max-md:hidden">Search</span>
          <span className="flex gap-0.5 max-md:hidden">
            <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
            <kbd>K</kbd>
          </span>
        </button>
        {/* Linear's sidebar: quiet monochrome rows; the page you're on is a lighter row whose
            background slides to the next page when you move (vt-nav-pill, a View Transition). */}
        <nav className="flex flex-col gap-px">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'relative flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium transition-colors duration-150',
                  isActive ? 'text-text' : 'text-muted hover:bg-surface-2/60 hover:text-text',
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && <span className="vt-nav-pill absolute inset-0 rounded-md bg-surface-2 ring-1 ring-border/70" aria-hidden />}
                  <Icon className={clsx('relative h-4 w-4 shrink-0', isActive ? 'text-accent' : 'text-muted')} />
                  <span className="relative max-md:hidden">{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-2 text-xs text-muted max-md:hidden">
          {t && t.onboarded && (
            <NavLink
              to="/progress"
              className="flex items-center gap-3 rounded-lg border border-border bg-surface p-2.5 transition-colors duration-150 hover:border-[color-mix(in_oklab,var(--border)_55%,var(--muted))]"
              title={`${t.minutes_this_week} of ${t.weekly_target_minutes} min this week`}
            >
              <Ring value={weekFrac} size={38} stroke={4} tone={weekFrac >= 1 ? 'good' : 'accent'} label="Weekly target">
                <StreakFlame lit={t.minutes_today > 0} className="h-4 w-4" />
              </Ring>
              <span className="min-w-0">
                <span className="block font-semibold text-text">
                  <Odometer text={t.streak} />-day streak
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
      <main className="page-backdrop vt-page min-w-0 flex-1 overflow-y-auto">
        {/* Where pages morph (transitions.ts), the transition is the entrance; elsewhere they rise in. */}
        <div key={location.pathname} className={clsx('h-full', !canMorph() && 'animate-page-in')}>
          <Outlet />
        </div>
      </main>
      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} />
    </div>
  )
}

/** The hue of the page at `path` (its sidebar entry's), for the light behind it. */
export function pageTone(path: string): Tone {
  const page = NAV.find((n) => (n.to === '/' ? path === '/' : path === n.to || path.startsWith(`${n.to}/`)))
  return page?.tone ?? 'indigo'
}
