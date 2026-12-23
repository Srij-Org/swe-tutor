// How an answer is sent: four buttons for how sure you are, all alike (so nothing nudges you towards claiming more than
// you know), and what else you can do on a quiet line under them. Sending takes two presses of the same button, or of
// its key (useAnswerKeys.ts): a stray one only highlights it.
import clsx from 'clsx'
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { motionAllowed } from '../../calm'
import { typing } from '../../focus'
import { CLOUD } from '../../mode'
import { modKey } from '../../platform'
import { PinnedToBottom } from '../phone/PinnedToBottom'
import { useKeyboardInset } from '../phone/useKeyboardInset'
import { ARMED, Button, LEAVE_ANSWER } from '../ui'
import { WhyLink } from '../WhyLink'

const CONFIDENCE = ['Guessing', 'Unsure', 'Fairly sure', 'Certain']
export const MAX_HINTS = 4

// What a button pressed once will do if it's pressed again.
const ARMED_LABEL: Record<string, string> = {
  ...Object.fromEntries(CONFIDENCE.map((label, i) => [`c${i + 1}`, `Submit as “${label}”`])),
  dk: '“I don\'t know”',
  new: '“New to me”',
  solution: 'Show the model answer (this answer then counts as assisted and comes back sooner)',
}

// Answered by typing: their box keeps the keys, so ⌘↵ is how you get to the confidence buttons.
const TYPED_KINDS = new Set(['short', 'scenario', 'design', 'critique', 'argue', 'numeric', 'predict_output', 'code', 'modify', 'fix', 'linkout', 'shell',
  'sql', 'debug', 'prompt', 'delegate', 'review_diff', 'locate', 'impact', 'planted_bug'])

/** What you can do with an answer, by button here or by key (useAnswerKeys): one of these for both. */
export type Ways = {
  /** How sure you are, 1 to 4. */
  onSure: (confidence: number) => void
  onDontKnow: () => void
  onNew?: () => void
  onHint?: () => void
}

type Props = Ways & {
  kind: string
  /** The one pressed once, by name: `c1` to `c4`, `dk`, `new`, `solution`. */
  armed: string | null
  /** There's an answer to send. */
  ready: boolean
  /** The one under way, by name: only it shows as busy, and nothing else can be pressed. */
  pending: string | null
  /** What to say while the answer is out being marked. */
  saying?: ReactNode
  hints?: number
  /** The tutor is still replying: a hint waits. */
  hintBusy?: boolean
  /** Offered once there are no more hints to take. */
  onSolution?: () => void
}

export function AnswerBar(props: Props) {
  return CLOUD ? <PhoneBar {...props} /> : <MacBar {...props} />
}

function MacBar({ kind, armed, ready, pending, saying, hints = 0, hintBusy, onSure, onDontKnow, onNew, onHint, onSolution }: Props) {
  const leftBox = useLeftBox()
  const quiet = (name: string) => ({ armed: armed === name, busy: pending === name, disabled: !!pending })
  // What a key lights up is on screen, however long the question above it.
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (armed || leftBox) bar.current?.scrollIntoView({ block: 'nearest', behavior: motionAllowed() ? 'smooth' : 'auto' })
  }, [armed, leftBox])
  return (
    <div ref={bar} className="scroll-mb-4 space-y-2.5 border-t border-border pt-4">
      <p className="text-sm leading-6 text-muted" aria-live="polite">
        {saying ? (
          <span className="font-medium text-text">{saying}</span>
        ) : armed ? (
          <span className="font-medium text-accent">
            {ARMED_LABEL[armed]}: press it again to confirm,{' '}
            {/* Trying with a hint keeps you working out the answer; none taken yet, so offer one. */}
            {armed === 'dk' && hints === 0 && onHint ? 'or H for a hint first.' : 'or choose another.'}
          </span>
        ) : leftBox ? (
          <span className="font-medium text-accent">How sure are you? Press 1–4, then the same key again to submit.</span>
        ) : (
          <>
            How sure are you? Choose, then press again to submit. <WhyLink id="confidence" />
            {TYPED_KINDS.has(kind) && (
              <span className="text-xs">
                {' '}
                In the answer box, <kbd>{modKey()}</kbd>
                <kbd>↵</kbd> takes you here.
              </span>
            )}
          </>
        )}
      </p>
      <HowSure armed={armed} ready={ready} pending={pending} onSure={onSure} className={clsx(leftBox && !armed && !pending && ARMED)} />
      <div className="-ml-3 flex flex-wrap items-center gap-x-1 gap-y-2">
        <Quiet {...quiet('dk')} hotkey="0" onClick={onDontKnow}>
          I don't know
        </Quiet>
        {onNew && (
          <Quiet {...quiet('new')} hotkey="N" onClick={onNew} tip="Some ideas in this question are new to you: learn them first, then come back to it">
            New to me
          </Quiet>
        )}
        {onHint && <HintButton hotkey="H" hints={hints} disabled={!!pending || hintBusy} onClick={onHint} />}
        {onSolution && (
          <Quiet {...quiet('solution')} onClick={onSolution}>
            {armed === 'solution' ? 'Click again to show it' : 'Show solution'}
          </Quiet>
        )}
        {hints > 0 && <span className="ml-2 text-xs text-muted">A right answer counts for a little less with a hint.</span>}
      </div>
    </div>
  )
}

/** A hint from the tutor: up to four, each bigger than the last. */
export function HintButton({ hints, disabled, ...props }: { hints: number } & ComponentProps<typeof Quiet>) {
  return (
    <Quiet {...props} disabled={disabled || hints >= MAX_HINTS} tip="A nudge from the tutor. A right answer then counts for a little less.">
      Hint{hints > 0 && ` (${hints}/${MAX_HINTS})`}
    </Quiet>
  )
}

/** One of the quiet ones: its key, then what it does. */
function Quiet({ hotkey, armed, busy, children, ...props }: ComponentProps<typeof Button> & { hotkey?: string; armed?: boolean; busy?: boolean }) {
  return (
    <Button size="sm" variant="ghost" {...props} loading={busy} className={clsx(armed && ARMED)} aria-pressed={armed}>
      {hotkey && !busy && <kbd>{hotkey}</kbd>} {children}
    </Button>
  )
}

/** The four, in one row where there's room and two where there isn't. */
function HowSure({ armed, ready, pending, onSure, className, tall }: Pick<Props, 'armed' | 'ready' | 'pending' | 'onSure'> & { className?: string; tall?: boolean }) {
  return (
    <div className="@container">
      <div role="group" aria-label="How sure are you?" className={clsx('grid max-w-2xl grid-cols-2 gap-2 rounded-lg @lg:grid-cols-4', className)}>
        {CONFIDENCE.map((label, i) => {
          const name = `c${i + 1}`
          return (
            <Button
              key={name}
              onClick={() => onSure(i + 1)}
              disabled={!ready || !!pending}
              loading={pending === name}
              className={clsx(tall && 'h-12', armed === name && ARMED)}
              aria-pressed={armed === name}
            >
              {pending !== name && <kbd className="border-current/30 bg-transparent text-current">{i + 1}</kbd>} {label}
            </Button>
          )
        })}
      </div>
    </div>
  )
}

/** Whether ⌘↵ has just taken you out of the answer box, so the number keys work: until the keyboard is back in one. */
function useLeftBox() {
  const [left, setLeft] = useState(false)
  useEffect(() => {
    const onLeave = () => setLeft(true)
    const onFocus = (e: FocusEvent) => typing(e.target) && setLeft(false)
    window.addEventListener(LEAVE_ANSWER, onLeave)
    window.addEventListener('focusin', onFocus)
    return () => {
      window.removeEventListener(LEAVE_ANSWER, onLeave)
      window.removeEventListener('focusin', onFocus)
    }
  }, [])
  return left
}

/** The phone's, pinned to the bottom (and above the keyboard): four big buttons, or "I don't know". */
function PhoneBar({ armed, ready, pending, saying, onSure, onDontKnow }: Props) {
  const keyboard = useKeyboardInset()
  return (
    <>
      <div className="h-52" aria-hidden />
      <PinnedToBottom>
        <div className="glass-dense pb-safe fixed inset-x-0 bottom-0 z-20 border-t pt-3" style={keyboard ? { bottom: keyboard } : undefined}>
          <div className="mx-auto max-w-xl space-y-2 px-4">
            <p className="text-center text-sm text-muted" aria-live="polite">
              {saying ? (
                saying
              ) : armed ? (
                <span className="font-medium text-accent">{ARMED_LABEL[armed]}: tap again to confirm.</span>
              ) : ready ? (
                'How sure are you? Tap one, then tap it again.'
              ) : (
                'Answer, then say how sure you are.'
              )}
            </p>
            <HowSure armed={armed} ready={ready} pending={pending} onSure={onSure} tall />
            <Button
              variant="ghost"
              onClick={onDontKnow}
              disabled={!!pending}
              loading={pending === 'dk'}
              className={clsx('h-11 w-full', armed === 'dk' && ARMED)}
              aria-pressed={armed === 'dk'}
            >
              I don't know
            </Button>
          </div>
        </div>
      </PinnedToBottom>
    </>
  )
}
