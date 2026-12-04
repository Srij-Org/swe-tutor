import { Keyboard, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useFocusTrap, useRestoreFocus } from '../../focus'
import { modKey } from '../../platform'

const groups = (): { title: string; keys: { keys: string[]; label: string }[] }[] => [
  {
    title: 'Answering',
    keys: [
      { keys: ['A', '–', 'E'], label: 'Pick an option' },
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
      { keys: ['↵'], label: 'Continue to the next step' },
      { keys: ['P'], label: 'The rest of this session' },
      { keys: ['←'], label: 'Go back a step (read it again, add a note)' },
      { keys: ['→'], label: 'Looking back: the next step' },
      { keys: ['Esc'], label: 'Looking back: return to where you were' },
      { keys: ['?'], label: 'Show or hide these keys' },
    ],
  },
]

/** Every session key in one place. While it's open it takes the keyboard, so a stray press can't answer. */
export function ShortcutsOverlay({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  useRestoreFocus()
  useFocusTrap(dialog)
  useEffect(() => dialog.current?.focus(), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation()
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={onClose}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-2xl surface rounded-2xl border border-border p-6 shadow-lift"
        onMouseDown={(e) => e.stopPropagation()}
      >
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
      </div>
    </div>
  )
}
