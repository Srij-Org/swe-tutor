import { Bot, Send, X } from 'lucide-react'
import { useRestoreFocus } from '../focus'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, streamChat } from '../api'
import { Markdown } from './Markdown'
import { MathTextarea } from './math/MathTextarea'
import { Button, TypingDots } from './ui'

export type ChatMsg = { role: 'user' | 'assistant'; content: string }

export type TutorThread = ReturnType<typeof useTutor>

/** State for one tutor conversation thread (e.g. "item:42"), shared by the panel and hint button.
 * `open` is whether its panel shows: sending anything (a hint included) opens it, so a reply is
 * never hidden. */
export function useTutor(thread: string | null, openAtStart = false) {
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(openAtStart)

  useEffect(() => {
    setMessages([])
    setError(null)
    if (!thread) return
    let cancelled = false
    api
      .get<ChatMsg[]>(`/tutor/history?thread=${encodeURIComponent(thread)}`)
      .then((h) => !cancelled && setMessages(h.map((m) => ({ role: m.role, content: m.content }))))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [thread])

  const send = useCallback(
    async (message: string, opts: { draft?: string; hintLevel?: number } = {}) => {
      if (!thread || busy) return
      setOpen(true)
      setBusy(true)
      setError(null)
      setMessages((m) => [...m, { role: 'user', content: message }, { role: 'assistant', content: '' }])
      try {
        await streamChat({ thread, message, draft: opts.draft ?? '', hint_level: opts.hintLevel ?? 0 }, (chunk) =>
          setMessages((m) => {
            const copy = m.slice()
            copy[copy.length - 1] = { role: 'assistant', content: copy[copy.length - 1].content + chunk }
            return copy
          }),
        )
      } catch (e) {
        setError(errorText(e))
        setMessages((m) => (m[m.length - 1]?.content === '' ? m.slice(0, -1) : m))
      } finally {
        setBusy(false)
      }
    },
    [thread, busy],
  )

  return { thread, messages, busy, error, send, open, setOpen }
}

export function TutorPanel({
  tutor,
  draft,
  hintLevel,
  placeholder = 'Ask the tutor…',
  onClose,
  topic,
  note,
  takeFocus,
}: {
  tutor: TutorThread
  draft?: string
  hintLevel?: number
  placeholder?: string
  onClose?: () => void
  topic?: { id: string; track_id: string }
  /** Shown above the input, e.g. what asking costs before you've answered. */
  note?: string
  /** You opened it (rather than a coding step docking it): the input takes the keyboard. */
  takeFocus?: boolean
}) {
  const [input, setInput] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useRestoreFocus(!!takeFocus)
  useEffect(() => {
    if (takeFocus) root.current?.querySelector('textarea')?.focus()
  }, [takeFocus])
  // Esc puts the tutor away, from anywhere in it.
  const onEsc = (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
    if (e.key !== 'Escape' || !onClose) return false
    e.preventDefault()
    e.stopPropagation()
    onClose()
    return true
  }
  const bottom = useRef<HTMLDivElement>(null)
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [tutor.messages])

  const submit = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    tutor.send(text, { draft, hintLevel })
  }

  return (
    <div ref={root} className="flex h-full flex-col" onKeyDown={onEsc}>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Bot className="h-4 w-4 text-accent" /> Tutor
        </div>
        {onClose && (
          <button onClick={onClose} className="text-muted hover:text-text" aria-label="Close tutor">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {tutor.messages.length === 0 && (
          <p className="text-sm text-muted">
            Stuck? Ask a question or press <kbd>H</kbd> for a hint. The tutor guides you step by step instead of giving
            the answer away: working it out is what makes it stick.
          </p>
        )}
        {tutor.messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="ml-8 animate-rise rounded-lg rounded-br-sm bg-accent-soft px-3 py-2 text-sm">
              {m.content}
            </div>
          ) : (
            <div key={i} className="mr-4 animate-rise text-sm">
              {m.content ? <Markdown className="prose-sm!">{m.content}</Markdown> : <TypingDots className="py-2" />}
            </div>
          ),
        )}
        {tutor.error && <p className="text-sm text-bad">{tutor.error}</p>}
        <div ref={bottom} />
      </div>
      <div className="border-t border-border p-3">
        {note && <p className="mb-2 text-xs text-muted">{note}</p>}
        <div className="flex gap-2">
          <MathTextarea
            compact
            topic={topic}
            value={input}
            onChange={setInput}
            onKeyDown={(e) => {
              if (onEsc(e)) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit()
              }
              e.stopPropagation()
            }}
            rows={2}
            placeholder={placeholder}
            className="w-full resize-none rounded-lg border border-border bg-surface py-2 pl-3 pr-9 text-sm outline-none focus:border-accent"
          />
          <Button variant="primary" onClick={submit} disabled={!input.trim()} loading={tutor.busy} aria-label="Send">
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}
