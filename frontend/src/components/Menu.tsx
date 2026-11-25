// The menu (M, or Menu in the top frame): the pages, the brain's regions with how much of each is
// lit, and your status, which the old sidebar held. It opens under the top frame; Esc, M or its own
// Close put it away, Tab stays inside it, and the number keys jump straight to a page.

import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { Link, NavLink, useNavigate } from 'react-router'
import { api, type GraphData, type Pulse, type StatusData } from '../api'
import { isRepoTrack } from '../brain/regions'
import { typing, useFocusTrap } from '../focus'
import { NAV } from './nav'
import { Button, Frame, ProgressBar, StreakFlame } from './ui'

export type Warning = { text: string; tone: 'warn' | 'bad'; to?: string }

/** What needs your attention: shown in the menu, and as island messages once each time the app opens. */
export function warnings(s: StatusData | undefined): Warning[] {
  if (!s) return []
  const out: Warning[] = []
  if (!(s.claude_ready ?? s.api_key)) out.push({ text: 'No API key. Add one in Settings.', tone: 'warn', to: '/settings' })
  if (s.vault_error) out.push({ text: "Obsidian notes aren't updating. See Settings.", tone: 'warn', to: '/settings' })
  if (s.budget.warn) {
    const spent = `$${s.budget.spent.toFixed(2)} of $${s.budget.budget.toFixed(0)}`
    out.push(
      s.budget.exceeded
        ? { text: `Monthly budget reached: ${spent}`, tone: 'bad', to: '/settings' }
        : { text: `Budget 80% used: ${spent}`, tone: 'warn', to: '/settings' },
    )
  }
  return out
}

/** Each track as a region: how many of its topics have at least one level learned. */
export function regions(g: GraphData | undefined) {
  if (!g) return []
  return [...g.tracks]
    .filter((t) => !isRepoTrack(t.id)) // codebases you study have their own page (and share one lobe)
    .sort((a, b) => a.order - b.order)
    .map((t) => {
      const topics = g.topics.filter((x) => x.track_id === t.id)
      return { id: t.id, name: t.name, lit: topics.filter((x) => x.edge > 0).length, total: topics.length }
    })
    .filter((r) => r.total > 0)
}

export function Menu({
  open,
  onClose,
  status,
  today,
}: {
  open: boolean
  onClose: () => void
  status?: StatusData
  today?: Pulse
}) {
  const navigate = useNavigate()
  const first = useRef<HTMLAnchorElement>(null)
  const box = useRef<HTMLDivElement>(null)
  // A modal layer: Tab cycles inside it (its own Close is the way out), never into the frame behind.
  useFocusTrap(box, open)
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph'), enabled: open })

  useEffect(() => {
    if (!open) return
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (typing(e.target)) return // a digit typed into a field is text
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (/^[1-9]$/.test(e.key) && NAV[Number(e.key) - 1]) {
        e.preventDefault()
        onClose()
        navigate(NAV[Number(e.key) - 1].to)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, navigate])

  if (!open) return null
  const rs = regions(graph.data)
  const lit = rs.reduce((n, r) => n + r.lit, 0)
  const total = rs.reduce((n, r) => n + r.total, 0)
  const warns = warnings(status)
  const t = today
  return (
    <div
      ref={box}
      id="menu"
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      className="fixed inset-x-0 top-14 bottom-0 z-20 animate-page-in overflow-y-auto bg-bg/95 backdrop-blur-sm"
    >
      <div className="mx-auto grid max-w-6xl gap-12 px-8 py-12 md:grid-cols-[0.9fr_1.3fr_0.9fr]">
        <nav aria-label="Pages">
          <h2 className="eyebrow mb-4 text-faint">pages</h2>
          <ul className="space-y-1">
            {NAV.map((n, i) => (
              <li key={n.to}>
                <NavLink
                  ref={i === 0 ? first : undefined}
                  to={n.to}
                  end={n.to === '/'}
                  onClick={onClose}
                  className="group flex items-baseline gap-4 py-1"
                >
                  {({ isActive }) => (
                    <>
                      <kbd className="w-5 text-center">{i + 1}</kbd>
                      <span
                        className={clsx(
                          'font-display text-3xl font-medium transition-colors duration-150 group-hover:text-text group-focus-visible:text-accent',
                          isActive ? 'text-text' : 'text-muted',
                        )}
                      >
                        {n.label}
                      </span>
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <section aria-label="Regions">
          <h2 className="eyebrow mb-1 text-faint">regions</h2>
          <p className="mb-4 font-mono text-xs text-muted">{graph.data ? `${lit} of ${total} topics lit` : 'reading the map…'}</p>
          <ul className="space-y-0.5">
            {rs.map((r) => (
              <li key={r.id}>
                <Link
                  to={`/map?track=${r.id}`}
                  onClick={onClose}
                  className="grid grid-cols-[1fr_3rem_2.5rem] items-center gap-3 py-1 text-sm text-muted transition-colors duration-150 hover:text-text"
                >
                  <span className="truncate">{r.name}</span>
                  <ProgressBar value={r.total ? r.lit / r.total : 0} />
                  <span className="text-right font-mono text-xs tabular-nums">
                    {r.lit}/{r.total}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Status" className="space-y-3">
          <h2 className="eyebrow mb-1 text-faint">status</h2>
          {t?.onboarded && (
            <>
              <Frame className="p-4">
                <p className="eyebrow text-muted">streak</p>
                <p className="mt-1 flex items-center gap-2 font-display text-xl font-medium">
                  <StreakFlame lit={t.minutes_today > 0} className="h-5 w-5" />
                  {t.streak} {t.streak === 1 ? 'day' : 'days'}
                </p>
              </Frame>
              <Frame className="p-4">
                <p className="eyebrow text-muted">this week</p>
                <p className="mt-1 font-display text-xl font-medium">
                  {t.minutes_this_week} min <span className="font-mono text-xs font-normal text-faint">of {t.weekly_target_minutes}</span>
                </p>
                <ProgressBar
                  className="mt-2"
                  value={t.weekly_target_minutes ? t.minutes_this_week / t.weekly_target_minutes : 0}
                  tone={t.minutes_this_week >= t.weekly_target_minutes ? 'good' : 'accent'}
                  label="This week's study against your target"
                />
              </Frame>
            </>
          )}
          {status && (
            <Frame className="p-4">
              <p className="eyebrow text-muted">spent this month</p>
              <p className="mt-1 font-display text-xl font-medium">
                ${status.budget.spent.toFixed(2)} <span className="font-mono text-xs font-normal text-faint">of ${status.budget.budget.toFixed(0)}</span>
              </p>
            </Frame>
          )}
          {warns.map((w) => (
            <Link
              key={w.text}
              to={w.to ?? '/settings'}
              onClick={onClose}
              className={clsx('block border px-3 py-2 text-sm', w.tone === 'bad' ? 'border-bad/40 text-bad' : 'border-warn/40 text-warn')}
            >
              {w.text}
            </Link>
          ))}
          {status && warns.length === 0 && <p className="font-mono text-xs text-good">all systems fine</p>}
          <div className="flex items-center justify-between gap-3 pt-4">
            <p className="font-mono text-xs text-faint">esc to close · 1-{NAV.length} to jump</p>
            <Button type="button" variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={onClose}>
              Close menu
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
