import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigationType } from 'react-router'
import { api, errorText, type Pulse, type StatusData } from '../api'
import { CommandPalette } from './CommandPalette'
import { island } from './Island'
import { Menu, warnings } from './Menu'
import { NAV } from './nav'
import { Rail } from './Rail'
import { typing } from '../focus'
import { useBaseTitle } from '../title'
import { modKey } from '../platform'
import { entersAlone } from '../transitions'
import { BrainStage } from '../brain/BrainStage'

/** Warnings go up as island messages once each time the app opens, since the menu is out of sight. */
let warned = false

export function Layout() {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), refetchInterval: 60_000 })
  // Not /today: that starts writing the session's questions ahead (paid), which only Today should.
  // Every 5 minutes (and on coming back to the window): each call reads the shared database, which
  // the free plan meters as egress.
  const pulse = useQuery({ queryKey: ['pulse'], queryFn: () => api.get<Pulse>('/pulse'), refetchInterval: 300_000 })
  const [paletteOpen, setPalette] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // One layer at a time: opening the palette puts the menu away (its keys would act on what you type).
  const setPaletteOpen = useCallback((open: boolean) => {
    if (open) setMenuOpen(false)
    setPalette(open)
  }, [])
  const menuButton = useRef<HTMLButtonElement>(null)
  const location = useLocation()
  const arrivedBy = useNavigationType()
  const main = useRef<HTMLElement>(null)
  const page = NAV.find((n) => (n.to === '/' ? location.pathname === '/' : location.pathname.startsWith(n.to))) ??
    (location.pathname.startsWith('/progress') ? NAV.find((n) => n.to === '/progress') : undefined)

  useBaseTitle(page?.label)

  // A new page opens at its top and takes the keyboard (Tab starts in it, not back at the frame); Back
  // and Forward return to where you were on that page. `main` outlives the pages, so without this a
  // page opened wherever the last one was scrolled to.
  const scrolls = useRef(new Map<string, number>())
  const last = useRef<string | null>(null)
  useEffect(() => {
    const el = main.current
    if (!el) return
    const key = location.key
    const moved = last.current !== null && last.current !== location.pathname
    if (moved) {
      const top = arrivedBy === 'POP' ? (scrolls.current.get(key) ?? 0) : 0
      el.scrollTop = top
      // A page still laying out is too short to scroll yet: once more when it has.
      if (top) requestAnimationFrame(() => (el.scrollTop = top))
      el.focus({ preventScroll: true })
    }
    last.current = location.pathname
    const save = () => scrolls.current.set(key, el.scrollTop)
    el.addEventListener('scroll', save, { passive: true })
    return () => el.removeEventListener('scroll', save)
  }, [location.key, location.pathname, arrivedBy])

  const closeMenu = useCallback(() => {
    setMenuOpen(false)
    menuButton.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault()
        if (menuOpen) closeMenu()
        else setMenuOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen, closeMenu])

  useEffect(() => {
    if (warned || !status.data) return
    warned = true
    for (const w of warnings(status.data)) island(w.text, w.tone)
  }, [status.data])

  return (
    <div className="flex h-full flex-col">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:border focus:border-accent focus:bg-bg focus:px-3 focus:py-1.5 focus:text-sm">
        Skip to content
      </a>
      {/* The ember brain, behind every page: forward on Today, a small glyph elsewhere. */}
      <BrainStage />
      {/* The top frame: the wordmark and where you are, then search, the time and the menu. */}
      <header className="vt-frame relative z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-bg px-6">
        <div className="flex min-w-0 items-baseline gap-3">
          <NavLink to="/" className="font-display text-sm font-semibold whitespace-nowrap">
            SWE Tutor
          </NavLink>
          {page && <span className="eyebrow truncate text-faint">/ {page.label}</span>}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setPaletteOpen(true)} className={HUD_BUTTON} title="Jump to a page or topic">
            <Search className="h-4 w-4" />
            <span className="flex gap-0.5 max-sm:hidden">
              <kbd>{modKey()}</kbd>
              <kbd>K</kbd>
            </span>
          </button>
          <Clock />
          <button
            ref={menuButton}
            type="button"
            onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
            aria-expanded={menuOpen}
            aria-controls="menu"
            className={clsx(HUD_BUTTON, menuOpen && 'border-accent text-text')}
          >
            {menuOpen ? 'Close' : 'Menu'}
            <kbd className="max-sm:hidden">M</kbd>
          </button>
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
      {/* While the menu is open the page behind it is out of reach (Tab stays inside the menu, which has its own Close). */}
      <div className="flex min-h-0 flex-1">
      <Rail />
      <main ref={main} id="content" tabIndex={-1} inert={menuOpen} className="page-backdrop vt-page relative z-10 min-w-0 flex-1 overflow-y-auto outline-none">
        {/* Where a page was morphed in (transitions.ts), that is its entrance; otherwise it rises in. */}
        <div key={location.pathname} className={clsx('h-full', entersAlone() && 'animate-page-in')}>
          <Outlet />
        </div>
      </main>
      </div>
      <Menu open={menuOpen} onClose={closeMenu} status={status.data} today={pulse.data} />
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
