import { useQuery } from '@tanstack/react-query'
import { useBaseTitle } from '../../title'
import clsx from 'clsx'
import { Home, ListTree, MoreHorizontal, TrendingUp } from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { api, type StatusData } from '../../api'
import { Ambience } from '../Ambience'
import { canMorph } from '../../transitions'
import { SubjectKeeper } from '../../subject'
import { SubjectSwitcher } from '../SubjectSwitcher'
import { day, pollEvery } from '../egress'

/** The phone's tabs: four, so each is a wide target (at least 44pt) on a 393pt-wide screen. */
export const PHONE_TABS: { to: string; label: string; icon: typeof Home }[] = [
  { to: '/', label: 'Today', icon: Home },
  { to: '/progress', label: 'Progress', icon: TrendingUp },
  { to: '/topics', label: 'Topics', icon: ListTree },
  { to: '/more', label: 'More', icon: MoreHorizontal },
]

/** The phone's app shell: the page scrolls the document itself (so tapping the status bar goes to
 * the top), with the tab bar pinned above the home indicator. */
export function PhoneLayout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: (q) => pollEvery('phone-status', q.state.data) })
  const location = useLocation()
  useBaseTitle(PHONE_TABS.find((t) => (t.to === '/' ? location.pathname === '/' : location.pathname.startsWith(t.to)))?.label)
  const budget = status.data?.budget
  const egress = status.data?.egress
  return (
    <div className="page-backdrop min-h-dvh">
      <Ambience />
      <SubjectKeeper />
      <main className="vt-page with-tab-bar pt-safe mx-auto max-w-xl px-4">
        {/* The subject you're in, on every tab: each is its own space, as on the Mac. */}
        <div className="pt-3">
          <SubjectSwitcher />
        </div>
        {budget?.exceeded && (
          <p className="mt-2 rounded-lg bg-bad-soft p-3 text-sm text-bad">
            This month's budget is used up (${budget.spent.toFixed(2)} of ${budget.budget.toFixed(0)}). Raise it on your computer.
          </p>
        )}
        {egress?.exceeded && (
          <p className="mt-2 rounded-lg bg-warn-soft p-3 text-sm text-warn">
            The shared database's free allowance is used up. Supabase may block it until {day(egress.resets_on)};
            if it does, answers can't be saved.
          </p>
        )}
        <div key={location.pathname} className={canMorph() ? undefined : 'animate-page-in'}>
          <Outlet />
        </div>
      </main>
      <nav
        aria-label="Sections"
        className="glass vt-frame pb-safe fixed inset-x-0 bottom-0 z-30 border-t"
      >
        <div className="mx-auto flex max-w-xl">
          {PHONE_TABS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 pt-1.5 text-label font-medium transition-colors',
                  '[&>svg]:transition-transform [&>svg]:duration-150 [&>svg]:ease-settle active:[&>svg]:scale-90',
                  isActive ? 'text-accent' : 'text-muted',
                )
              }
            >
              <Icon className="h-6 w-6" aria-hidden />
              {label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  )
}
