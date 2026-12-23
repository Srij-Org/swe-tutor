import { useQuery } from '@tanstack/react-query'
import { Lightbulb, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { api, errorText, type Pulse, type StatusData } from '../api'
import { CommandPalette } from './CommandPalette'
import { island } from './Island'
import { pageOf, useNav } from './nav'
import { Rail } from './Rail'
import { SubjectSwitcher } from './SubjectSwitcher'
import { Trail } from './Trail'
import { PageIn } from './ui'
import { SubjectKeeper, useChooseFirst } from '../subject'
import { warnings } from './warnings'
import { pollEvery } from './egress'
import { typing, usePageKeys } from '../focus'
import { useScrollKept } from '../kept'
import { useRecents } from '../recents'
import { useAddress } from '../title'
import { modKey } from '../platform'
import { BrainStage } from '../brain/BrainStage'
import { useBrainBooting } from '../brain/stage'

/** Warnings go up as island messages once each time the app opens (after the brain's boot, if it has one). */
let warned = false

const SCROLL_KEYS = [' ', 'PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp']

export function Layout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: (q) => pollEvery('status', q.state.data) })
  // Not /today: that works out all of its page, which only Today needs.
  // Every 5 minutes (and on coming back to the window): each call reads the shared database, which
  // the free plan meters as egress (less often in saver mode: egress.ts).
  // Kept fresh here for ⌘K and the brain, which read it from the cache.
  useQuery({ queryKey: ['pulse'], queryFn: () => api.get<Pulse>('/pulse'), refetchInterval: pollEvery('pulse', status.data) })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const main = useRef<HTMLElement>(null)
  const nav = useNav()
  const chooseFirst = useChooseFirst()

  useAddress()
  useRecents()
  useScrollKept(main) // (A page scrolls `main`, never a box of its own.)

  // The number keys jump to the rail's pages, in its order. Not while you type (a digit is text), and
  // not with ⌘K or another dialog open: its own keys come first.
  usePageKeys((e) => {
    // Nothing has the keyboard yet (the app has just opened): the keys that scroll are the page's.
    if (e.target === document.body && SCROLL_KEYS.includes(e.key)) return main.current?.focus({ preventScroll: true })
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
    const to = /^[1-9]$/.test(e.key) ? nav[Number(e.key) - 1]?.to : undefined
    if (!to) return
    e.preventDefault()
    navigate(to)
  }, !paletteOpen)

  const booting = useBrainBooting()
  useEffect(() => {
    if (warned || booting || !status.data) return
    warned = true
    for (const w of warnings(status.data)) island(w.text, w.tone)
  }, [status.data, booting])

  return (
    <div className="flex h-full flex-col">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:border focus:border-accent focus:bg-bg focus:px-3 focus:py-1.5 focus:text-sm">
        Skip to content
      </a>
      {/* The ember brain, behind every page: forward on Today, a small glyph elsewhere. */}
      <BrainStage />
      <SubjectKeeper />
      {/* The top frame: the wordmark and where you are, then search and the time. */}
      <header className="top-frame relative z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-bg px-6">
        {/* The wordmark, the subject you're in (each its own space: the switcher), then the way to this page. */}
        <div className="flex min-w-0 items-center gap-2">
          <NavLink to="/" className="font-display text-sm font-semibold whitespace-nowrap max-sm:hidden">
            Personal Tutor
          </NavLink>
          <span className="text-faint max-sm:hidden" aria-hidden>/</span>
          <SubjectSwitcher />
          <Trail />
        </div>
        <div className="flex items-center gap-2">
          <Link to="/guide" className={HUD_BUTTON}>
            <Lightbulb className="h-4 w-4" aria-hidden />
            <span className="max-md:sr-only">Guide</span>
          </Link>
          <button type="button" onClick={() => setPaletteOpen(true)} className={HUD_BUTTON} aria-label="Jump to a page or topic">
            <Search className="h-4 w-4" />
            <span className="flex gap-0.5 max-sm:hidden">
              <kbd>{modKey()}</kbd>
              <kbd>K</kbd>
            </span>
          </button>
          <Clock />
        </div>
      </header>
      {/* The app behind this window isn't answering: say so on every page, until it does. */}
      {status.isError && (
        <div role="alert" className="relative z-30 flex shrink-0 items-center justify-between gap-4 border-b border-bad/30 bg-bad-soft px-6 py-2 text-sm text-bad">
          <span>{errorText(status.error)}</span>
          <button type="button" onClick={() => status.refetch()} className="shrink-0 underline">
            Try again
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
      <Rail />
      <main ref={main} id="content" tabIndex={-1} className="page-backdrop relative z-10 min-w-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable] has-[[data-docked]]:[scrollbar-color:var(--border-strong)_var(--surface)]">
        <PageIn key={pageOf(location.pathname)} className="h-full">
          {chooseFirst ? <Navigate to="/welcome" replace /> : <Outlet />}
        </PageIn>
      </main>
      </div>
      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} />
    </div>
  )
}

const HUD_BUTTON =
  'inline-flex h-8 items-center gap-2 border border-border px-2.5 text-compact text-muted transition-colors duration-150 hover:border-border-strong hover:text-text'

/** The local time, as on an instrument panel. */
function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <time className="px-1.5 font-mono text-xs text-muted tabular-nums max-sm:hidden" dateTime={now.toISOString()}>
      {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
    </time>
  )
}
