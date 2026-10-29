import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Home, ListTree, MoreHorizontal, TrendingUp } from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { api, type StatusData } from '../../api'
import { Ambience } from '../Ambience'
import { canMorph } from '../../transitions'
import type { Tone } from '../tones'

/** The phone's tabs: four, so each is a wide target (at least 44pt) on a 393pt-wide screen. */
export const PHONE_TABS: { to: string; label: string; icon: typeof Home; tone: Tone }[] = [
  { to: '/', label: 'Today', icon: Home, tone: 'indigo' },
  { to: '/progress', label: 'Progress', icon: TrendingUp, tone: 'sky' },
  { to: '/topics', label: 'Topics', icon: ListTree, tone: 'violet' },
  { to: '/more', label: 'More', icon: MoreHorizontal, tone: 'slate' },
]

function phoneTone(path: string): Tone {
  if (path.startsWith('/topic/')) return 'violet'
  if (path.startsWith('/stats')) return 'slate'
  return PHONE_TABS.find((t) => (t.to === '/' ? path === '/' : path.startsWith(t.to)))?.tone ?? 'indigo'
}

/** The phone's app shell: the page scrolls the document itself (so tapping the status bar goes to
 * the top), with the tab bar pinned above the home indicator. */
export function PhoneLayout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: 120_000 })
  const location = useLocation()
  const budget = status.data?.budget
  return (
    <div className="page-backdrop min-h-dvh">
      <Ambience tone={phoneTone(location.pathname)} live={location.pathname === '/'} />
      <main className="vt-page with-tab-bar pt-safe mx-auto max-w-xl px-4">
        {budget?.exceeded && (
          <p className="mt-2 rounded-lg bg-bad-soft p-3 text-sm text-bad">
            This month's budget is used up (${budget.spent.toFixed(2)} of ${budget.budget.toFixed(0)}). Raise it on your Mac.
          </p>
        )}
        <div key={location.pathname} className={canMorph() ? undefined : 'animate-page-in'}>
          <Outlet />
        </div>
      </main>
      <nav
        aria-label="Sections"
        className="glass vt-sidebar pb-safe fixed inset-x-0 bottom-0 z-30 border-t"
      >
        <div className="mx-auto flex max-w-xl">
          {PHONE_TABS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 pt-1.5 text-[11px] font-medium transition-colors',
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
