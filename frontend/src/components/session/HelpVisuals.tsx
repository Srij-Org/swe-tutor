// The pictures a lesson help card can carry (engine/lesson_help.py): a trace you step through, and
// a small chart (HelpChart.tsx). Both are drawn from data the model wrote (schemas.Trace, schemas.Chart),
// never from code it wrote. A trace asks you to guess the next state first where that teaches most: engaging
// with a visualisation matters more than watching one (Hundhausen, Douglas & Stasko, 2002).

import clsx from 'clsx'
import { ChevronLeft, ChevronRight, ListOrdered } from 'lucide-react'
import { useState } from 'react'
import type { HelpTrace } from '../../api'
import { Button } from '../ui'

/** A trace, one step at a time: the states so far as rows, what changed in the newest marked, and its
 * note under the table. A step with a `predict` question asks it (and takes a guess) before it shows. */
export function TraceStepper({ trace }: { trace: HelpTrace }) {
  const steps = trace.steps
  const [shown, setShown] = useState(0) // the newest step on screen
  const [asking, setAsking] = useState(false) // the next step's question is up
  const [guesses, setGuesses] = useState<Record<number, string>>({})
  const [guess, setGuess] = useState('')
  const next = steps[shown + 1]

  const forward = () => {
    if (!next) return
    if (next.predict && !asking && !(shown + 1 in guesses)) {
      setAsking(true)
      return
    }
    if (asking) setGuesses({ ...guesses, [shown + 1]: guess.trim() })
    setAsking(false)
    setGuess('')
    setShown(shown + 1)
  }
  const back = () => {
    if (asking) setAsking(false) // only the question goes: its step wasn't showing yet
    else setShown(Math.max(0, shown - 1))
  }
  const current = steps[shown]

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left font-mono text-xs">
          <caption className="sr-only">{trace.title}</caption>
          <thead>
            <tr className="bg-surface-2 text-muted">
              <th scope="col" className="px-2 py-1 font-medium">Step</th>
              {trace.columns.map((c) => (
                <th key={c} scope="col" className="px-2 py-1 font-medium">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {steps.slice(0, shown + 1).map((s, i) => (
              <tr key={i} className={clsx('border-t border-border', i === shown ? 'text-text' : 'text-muted')}>
                <th scope="row" className="px-2 py-1 font-normal whitespace-nowrap">{s.label}</th>
                {trace.columns.map((c) => {
                  const changed = i > 0 && i === shown && (s.state[c] ?? '') !== (steps[i - 1].state[c] ?? '')
                  return (
                    <td key={c} data-changed={changed || undefined} className={clsx('px-2 py-1', changed && 'bg-accent-soft text-accent')}>
                      {s.state[c] ?? ''}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-live="polite" className="space-y-1 text-sm">
        {shown in guesses && guesses[shown] && <p className="text-xs text-muted">You guessed: {guesses[shown]}</p>}
        <p>{current.note}</p>
      </div>
      {asking && next && (
        <div className="space-y-2 rounded-lg bg-surface-2 p-3">
          <p className="text-sm font-medium">{next.predict}</p>
          <label className="block">
            <span className="text-label text-muted">Your guess (optional)</span>
            <input
              value={guess}
              onChange={(e) => setGuess(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  forward()
                }
              }}
              className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus:border-accent"
            />
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" disabled={shown === 0 && !asking} onClick={back}>
          <ChevronLeft className="h-4 w-4" /> Back
        </Button>
        <span className="text-xs text-muted">
          Step {shown + 1} of {steps.length}
        </span>
        <Button size="sm" variant={asking ? 'primary' : 'secondary'} disabled={!next} onClick={forward}>
          {asking ? 'Show the step' : 'Next'} <ChevronRight className="h-4 w-4" />
        </Button>
        {next && (
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 text-xs text-muted hover:text-accent"
            onClick={() => {
              setAsking(false)
              setShown(steps.length - 1)
            }}
          >
            <ListOrdered className="h-3.5 w-3.5" /> Show every step
          </button>
        )}
      </div>
    </div>
  )
}
