import { BookmarkPlus, Bot, Send, Square, X } from 'lucide-react'
import { useRestoreFocus } from '../focus'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, streamChat } from '../api'
import { Markdown } from './Markdown'
import { MathTextarea } from './math/MathTextarea'
import { KeepCard, type KeepTarget } from './session/Clarifications'
import { Button, TypingDots } from './ui'

/** `id`: the stored message (a reply has one once it's finished). */
export type ChatMsg = { role: 'user' | 'assistant'; content: string; id?: number }

export type TutorThread = ReturnType<typeof useTutor>

/** State for one tutor conversation thread (e.g. "item:42"), shared by the panel and hint button.
 * `open` is whether its panel shows: sending anything (a hint included) opens it, so a reply is
 * never hidden. */
export function useTutor(thread: string | null, openAtStart = false) {
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(openAtStart)

  // The reply being streamed, so it can be stopped: by you, or because the step it was for has gone
  // (its text must never land in the next step's conversation).
  const stream = useRef<AbortController | null>(null)
  const stop = useCallback(() => stream.current?.abort(), [])

  useEffect(() => {
    setMessages([])
    setError(null)
    if (!thread) return
    let cancelled = false
    api
      .get<ChatMsg[]>(`/tutor/history?thread=${encodeURIComponent(thread)}`)
      // Unless you've already asked something: an earlier conversation arriving late must not replace
      // the question you just sent (and the reply being written under it).
      .then((h) => {
        if (cancelled) return
        const past = h.map((m) => ({ role: m.role, content: m.content, id: m.id }))
        setMessages((now) => (now.length ? now : past))
      })
      // Said, so an empty panel isn't mistaken for a fresh start.
      .catch((e) => !cancelled && setError(`Couldn't load the earlier conversation: ${errorText(e)}`))
    return () => {
      cancelled = true
      stream.current?.abort()
    }
  }, [thread])

  /** Ask the tutor. False if it wasn't taken (a reply is still coming, or there's no thread): nothing
   * was sent, so nothing should be charged or cleared for it. `onDone` hears whether a reply arrived. */
  const send = useCallback(
    (
      message: string,
      opts: { draft?: string; hintLevel?: number; lessonId?: number; part?: number | null; onDone?: (ok: boolean) => void } = {},
    ): boolean => {
      if (!thread || busy) return false
      const ctl = new AbortController()
      stream.current = ctl
      setOpen(true)
      setBusy(true)
      setError(null)
      setMessages((m) => [...m, { role: 'user', content: message }, { role: 'assistant', content: '' }])
      void (async () => {
        try {
          const { message_id } = await streamChat(
            { thread, message, draft: opts.draft ?? '', hint_level: opts.hintLevel ?? 0, lesson_id: opts.lessonId, part: opts.part },
            (chunk) => {
              if (ctl.signal.aborted) return
              setMessages((m) => {
                const last = m[m.length - 1]
                if (last?.role !== 'assistant') return m
                return [...m.slice(0, -1), { role: 'assistant', content: last.content + chunk }]
              })
            },
            ctl.signal,
          )
          if (message_id !== undefined && !ctl.signal.aborted)
            setMessages((m) => {
              const last = m[m.length - 1]
              return last?.role === 'assistant' ? [...m.slice(0, -1), { ...last, id: message_id }] : m
            })
          opts.onDone?.(true)
        } catch (e) {
          opts.onDone?.(ctl.signal.aborted)
          if (!ctl.signal.aborted) {
            setError(errorText(e))
            setMessages((m) => (m[m.length - 1]?.content === '' ? m.slice(0, -1) : m))
          }
        } finally {
          // Stopped by you: keep what had arrived (drop an empty reply). Stopped by a new step: that
          // step's conversation is already its own.
          if (ctl.signal.aborted && stream.current === ctl) setMessages((m) => (m[m.length - 1]?.role === 'assistant' && m[m.length - 1].content === '' ? m.slice(0, -1) : m))
          if (stream.current === ctl) {
            stream.current = null
            setBusy(false)
          }
        }
      })()
      return true
    },
    [thread, busy],
  )

  return { thread, messages, busy, error, send, stop, open, setOpen }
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
  title = 'Tutor',
  intro,
  hints = false,
  keep,
}: {
  tutor: TutorThread
  draft?: string
  hintLevel?: number
  placeholder?: string
  onClose?: () => void
  topic?: { id: string; track_id: string }
  /** Shown above the input, e.g. what asking costs before you've answered. */
  note?: string
  /** You've just opened it (it isn't one left open from the step before): the input takes the keyboard. */
  takeFocus?: boolean
  /** Who you're talking to (the interviewer, the AI assistant), and what to say before you've asked. */
  title?: string
  intro?: string
  /** H asks for a hint here: before you've answered a question, and nowhere else. */
  hints?: boolean
  /** On a lesson: each reply can be kept under a part of it ("Add to the lesson"). */
  keep?: KeepTarget
}) {
  const [input, setInput] = useState('')
  // The reply being kept (its card shows under it).
  const [keeping, setKeeping] = useState<number | null>(null)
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
  // Follow the reply as it arrives only while you're at the bottom: scroll up to reread something and
  // it stays put. (No smooth scrolling: on every streamed word it would drag the panel.)
  const following = useRef(true)
  useEffect(() => {
    if (following.current) bottom.current?.scrollIntoView({ block: 'end' })
  }, [tutor.messages])

  // What you typed is cleared only once it's been taken, and comes back if sending it failed.
  const sent = useRef('')
  const submit = () => {
    const text = input.trim()
    if (!text || !tutor.send(text, { draft, hintLevel, lessonId: keep?.lessonId, part: keep?.partIndex })) return
    sent.current = text
    following.current = true
    setInput('')
  }
  useEffect(() => {
    if (!tutor.error || !sent.current) return
    const back = sent.current
    sent.current = ''
    setInput((now) => now || back)
  }, [tutor.error])

  return (
    <div ref={root} className="flex h-full flex-col" onKeyDown={onEsc}>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Bot className="h-4 w-4 text-accent" /> {title}
        </div>
        {onClose && (
          <button onClick={onClose} className="text-muted hover:text-text" aria-label={`Close ${title.toLowerCase()}`}>
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div
        className="flex-1 space-y-3 overflow-y-auto p-4"
        onScroll={(e) => {
          const el = e.currentTarget
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        {tutor.messages.length === 0 &&
          (intro !== undefined ? (
            <p className="text-sm text-muted">{intro}</p>
          ) : (
            <p className="text-sm text-muted">
              Stuck? Ask a question{hints && <> or press <kbd>H</kbd> for a hint</>}. The tutor guides you step by step
              instead of giving the answer away: working it out is what makes it stick.
            </p>
          ))}
        {tutor.messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="ml-8 animate-rise rounded-lg rounded-br-sm bg-accent-soft px-3 py-2 text-sm">
              {m.content}
            </div>
          ) : (
            <div key={i} className="mr-4 animate-rise text-sm">
              {m.content ? <Markdown className="prose-sm!">{m.content}</Markdown> : <TypingDots className="py-2" />}
              {keep && m.id !== undefined &&
                (keeping === m.id ? (
                  <KeepCard target={keep} messageId={m.id} onDone={() => setKeeping(null)} />
                ) : (
                  <button
                    type="button"
                    onClick={() => setKeeping(m.id!)}
                    className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-accent"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" /> Add to the lesson
                  </button>
                ))}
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
          {tutor.busy ? (
            <Button onClick={tutor.stop} aria-label="Stop the reply" tip="Stop the reply">
              <Square className="h-3.5 w-3.5 fill-current" />
            </Button>
          ) : (
            <Button variant="primary" onClick={submit} disabled={!input.trim()} aria-label="Send">
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
