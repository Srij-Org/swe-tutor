// The boot (each time the app opens onto Today): the brain's surface forms and lights up where you know things, while a
// short checklist reads the real systems behind it. Under two seconds once it starts; any key or click skips it.
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import type { BrainData, Pulse, StatusData } from '../api'
import { Logo } from '../components/ui'
import { bootTimes } from './framing'
import { sharedRegion } from './regions'

export type BootLine = { key: string; text: string; tone: 'ok' | 'warm' | 'warn' }

/** What the boot reads out: the map, what's lit, what's cooling, what's ready, and the systems. */
export function bootLines(b?: BrainData, t?: Pick<Pulse, 'ready'>, s?: StatusData): BootLine[] {
  const lines: BootLine[] = []
  if (b) {
    lines.push({ key: 'cortex', text: `mapping ${b.summary.total} topics into ${b.tracks.filter((t) => !sharedRegion(t.id)).length} regions`, tone: 'ok' })
    lines.push({ key: 'recall', text: `${b.summary.lit} topics lit`, tone: 'ok' })
    lines.push({
      key: 'cooling',
      text: b.summary.cooling ? `${b.summary.cooling} due for review` : 'nothing due',
      tone: b.summary.cooling ? 'warm' : 'ok',
    })
  }
  if (t) lines.push({ key: 'frontier', text: `${t.ready} ready to start`, tone: 'ok' })
  if (s) {
    const ready = s.claude_ready ?? s.api_key
    lines.push({ key: 'claude', text: ready ? 'connected' : 'no api key', tone: ready ? 'ok' : 'warn' })
    lines.push({ key: 'vault', text: s.vault_error ? 'not updating' : 'synced', tone: s.vault_error ? 'warn' : 'ok' })
    lines.push({
      key: 'budget',
      text: `$${s.budget.spent.toFixed(2)} of $${s.budget.budget.toFixed(0)} this month`,
      tone: s.budget.warn ? 'warn' : 'ok',
    })
  }
  return lines
}

const VERDICT = { ok: 'ok', warm: 'warm', warn: 'check' }
const TONE = { ok: 'text-good', warm: 'text-heat-4', warn: 'text-warn' }

/** `started`: the brain is ready, and has begun to form (over `ms`). */
export function BootSequence({ lines, onSkip, ms, started }: { lines: BootLine[]; onSkip: () => void; ms: number; started: boolean }) {
  const [k, setK] = useState(0)
  const at = bootTimes(lines.map((l) => l.key))
  useEffect(() => {
    if (!started) return
    const start = performance.now()
    const timer = window.setInterval(() => {
      const v = Math.min(1, (performance.now() - start) / ms)
      setK(v)
      if (v >= 1) window.clearInterval(timer)
    }, 40)
    return () => window.clearInterval(timer)
  }, [ms, started])
  useEffect(() => {
    // Caught first and kept: the key that skips the boot doesn't also start a session or jump to a page.
    const skip = (e: Event) => {
      // Not a key that means something else: Tab moves on, and ⌘K, ⌘R and the like still work.
      if (e instanceof KeyboardEvent && (e.metaKey || e.ctrlKey || e.altKey || ['Tab', 'Shift', 'Meta', 'Control', 'Alt'].includes(e.key))) return
      e.preventDefault()
      e.stopPropagation()
      onSkip()
    }
    window.addEventListener('keydown', skip, { capture: true })
    window.addEventListener('pointerdown', skip, { capture: true })
    return () => {
      window.removeEventListener('keydown', skip, { capture: true })
      window.removeEventListener('pointerdown', skip, { capture: true })
    }
  }, [onSkip])
  return (
    <div role="status" aria-label="Starting up" className="pointer-events-none fixed inset-0 z-50">
      {/* The logo the page opened with (index.html, whose #boot this is) breathes on until the brain begins to form. */}
      {!started && <div id="boot"><Logo size={104} className="border-none bg-transparent" /></div>}
      <p className="absolute inset-x-0 top-10 text-center font-display text-sm tracking-[0.08em]">PERSONAL TUTOR</p>
      <p className="absolute top-10 right-10 font-mono text-xs text-faint">any key to skip</p>
      <div className="absolute bottom-10 left-10 grid w-[28rem] max-w-[calc(100vw-5rem)] gap-1 font-mono text-xs">
        {lines.map((l, i) => (
          <div
            key={l.key}
            className={clsx(
              'grid grid-cols-[5.5rem_1fr_auto] gap-3 transition-[opacity,translate] duration-300',
              k > at[i] ? 'opacity-100' : 'translate-y-1 opacity-0',
            )}
          >
            <span className="text-muted">{l.key}</span>
            <span>{l.text}</span>
            <span className={TONE[l.tone]}>{VERDICT[l.tone]}</span>
          </div>
        ))}
      </div>
      <div className="absolute right-10 bottom-11 grid w-56 gap-1.5 font-mono text-xs text-muted max-sm:hidden">
        <span>{Math.round(k * 100)}%</span>
        <div className="h-px bg-border-strong">
          <div className="h-px bg-heat-5" style={{ width: `${k * 100}%` }} />
        </div>
      </div>
    </div>
  )
}
