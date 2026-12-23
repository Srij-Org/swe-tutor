import { Keyboard, X } from 'lucide-react'
import { useEffect } from 'react'
import { altChord, modKey } from '../../platform'
import { Dialog } from '../ui'

const groups = (): { title: string; keys: { keys: string[]; label: string }[] }[] => [
  {
    title: 'Answering',
    keys: [
      { keys: ['A', '–', 'E'], label: 'Pick an option' },
      { keys: ['↑', '↓'], label: 'On an option, or a line to put in order: the one above or below' },
      { keys: [altChord('↑'), altChord('↓')], label: 'On a line to put in order: move it' },
      { keys: ['Esc'], label: 'Two-tier: back to changing the answer' },
      { keys: [modKey(), '↵'], label: 'Leave the answer box' },
    ],
  },
  {
    title: 'Submitting (press twice)',
    keys: [
      { keys: ['1', '–', '4'], label: 'Submit with confidence: Guessing to Certain' },
      { keys: ['0'], label: "I don't know" },
      { keys: ['N'], label: 'New to me' },
    ],
  },
  {
    title: 'Help and moving on',
    keys: [
      { keys: ['H'], label: 'Hint (up to 4)' },
      { keys: ['↵'], label: 'Continue to the next step; at the end, back to Today' },
      { keys: ['K'], label: 'At the end: keep going' },
      { keys: ['P'], label: 'The rest of this session' },
      { keys: [altChord('←')], label: 'Go back a step (read it again, add a note)' },
      { keys: ['←', '→'], label: 'Looking back: the step before or after' },
      { keys: ['Esc'], label: 'Looking back: return to where you were' },
      { keys: ['?'], label: 'Show or hide these keys' },
    ],
  },
]

/** Every session key in one place. While it's open the page's own keys wait (focus.ts forPage). */
export function ShortcutsOverlay({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '?' && !e.repeat) onClose() // the key that opened it puts it away
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <Dialog label="Keyboard shortcuts" onClose={onClose} className="max-w-2xl p-6">
      <div className="mb-5 flex items-center gap-2">
        <Keyboard className="h-5 w-5 text-accent" />
        <h2 className="text-lg font-semibold">Keyboard shortcuts</h2>
        <button onClick={onClose} className="ml-auto text-muted hover:text-text" aria-label="Close">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="stagger grid gap-6 sm:grid-cols-3">
        {groups().map((g, i) => (
          <section key={g.title} style={{ '--i': i } as React.CSSProperties}>
            <h3 className="mb-3 text-xs font-medium tracking-wide text-muted uppercase">{g.title}</h3>
            <ul className="space-y-3">
              {g.keys.map((k) => (
                <li key={k.label} className="text-sm">
                  <span className="mb-1 flex items-center gap-1">
                    {k.keys.map((key, j) =>
                      key === '–' ? (
                        <span key={j} className="text-xs text-muted">
                          to
                        </span>
                      ) : (
                        <kbd key={j} className="px-1.5 py-0.5 text-xs">
                          {key}
                        </kbd>
                      ),
                    )}
                  </span>
                  <span className="text-muted">{k.label}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-6 border-t border-border pt-4 text-xs text-muted">
        In an answer box, keys type as usual: <kbd>{modKey()}</kbd> <kbd>↵</kbd> takes you out to the confidence buttons.
      </p>
    </Dialog>
  )
}
