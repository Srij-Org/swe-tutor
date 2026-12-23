// A question in an interview drill (engine/interview.py): where it comes from, a soft timer
// against the company's time, the interviewer for clarifying questions (free: not a hint), your
// answer, the interviewer's follow-ups, then one mark for the whole exchange and the model answer.
// Design and coding questions climb the interview ladder (engine/ladder.py): on the lower rungs a
// guide or checklist sits beside the question, and the top rung is one timed sitting with no help.
import clsx from 'clsx'
import { Bot, CheckCircle2, CircleDot, Clock, ExternalLink, ListTree, MessageCircleQuestion, Play, RotateCcw, XCircle } from 'lucide-react'
import { lazy, useContext, useEffect, useState } from 'react'
import { api, CORRECT_SCORE, errorText, PARTLY_SCORE, ROUND_NAMES, type AnswerResult, type InterviewInfo, type InterviewPointMark, type KeyTerm, type LadderInfo, type Step } from '../../api'
import { MermaidDiagram } from '../MermaidDiagram'
import { Markdown } from '../Markdown'
import { OnDemand } from '../OnDemand'
import { signalAnswer } from '../SessionLight'
import { TutorPanel, useTutor, type TutorThread } from '../Tutor'
import { ARMED, ArmedNote, AS_TYPED, Badge, Button, Tip, useTwoStep, useWaitSeconds, waitingText } from '../ui'
import { clearDraft, isBlank, itemDraftKey, readDraft, useDraft, writeDraft } from '../../drafts'
import { ItemInput, RunOutput, TestList, type Draft } from './ItemInputs'
import { useActiveTime } from './useActiveTime'
import { useAnswerKeys } from './useAnswerKeys'
import { Ran, useRun } from './useRun'
import { StepPaused } from './paused'
import { HeldAnswer } from './Mock'
import { ModelAnswer } from './ModelAnswer'
import { AiAssistant, AiRoundAnswer, aiRoundResponse, projectText } from './AiRound'

const CodeEditor = lazy(() => import('../CodeEditor'))

type ItemStepData = Extract<Step, { type: 'item' }>

const CONFIDENCE = [
  { value: 1, label: 'Guessing' },
  { value: 2, label: 'Unsure' },
  { value: 3, label: 'Fairly sure' },
  { value: 4, label: 'Certain' },
]
const CODE = ['code', 'modify', 'fix', 'linkout']
const QUICK = ['mcq', 'two_tier']
const TIER = { 1: 'core', 2: 'solid', 3: "the role's bar" } as Record<number, string>

/** Text with its spacing evened out, to compare wording. */
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Where a question comes from, in a few words. */
export function provenanceLabel(info: InterviewInfo): string {
  const when = info.source?.reported_on ? `, ${info.source.reported_on}` : ''
  switch (info.provenance) {
    case 'reported':
      return `Reported at ${info.company}${when}`
    case 'cv':
      return info.experience ? `About your work at ${info.experience}` : 'From your CV'
    case 'debrief':
      return 'From your debrief'
    case 'own':
      return 'Your question'
    case 'codebase':
      return `About ${info.codebase ?? 'this codebase'}`
    case 'general':
      return 'A common interview question'
    default:
      return `In ${info.company}'s style`
  }
}

type Answer = Draft & { approach?: string; complexity?: string; edge_cases?: string; diagram?: string; own_tests?: string }

/** A coding question asked for the plan only (the ladder's first coding rung): no code. */
const planOnly = (info: InterviewInfo) => info.ladder?.mode === 'plan'

function answerReady(kind: string, a: Answer, plan = false): boolean {
  if (kind === 'mcq') return a.choice !== undefined
  if (kind === 'two_tier') return a.choice !== undefined && a.reason !== undefined
  if (plan) return !!a.approach?.trim() && !!a.complexity?.trim()
  if (CODE.includes(kind)) return !!a.code?.trim()
  return !!a.text?.trim()
}

function toResponse(kind: string, a: Answer, plan = false): Record<string, unknown> {
  if (kind === 'mcq') return { choice: a.choice }
  if (kind === 'two_tier') return { choice: a.choice, reason: a.reason }
  if (plan) return { approach: a.approach ?? '', complexity: a.complexity ?? '' }
  const extra = { approach: a.approach ?? '', complexity: a.complexity ?? '', edge_cases: a.edge_cases ?? '' }
  if (CODE.includes(kind)) return { code: a.code ?? '', ...extra }
  return { text: a.text ?? '', ...(a.diagram?.trim() ? { diagram: a.diagram } : {}) }
}

export function InterviewStep({
  data,
  sessionId,
  tutor,
  onAnswered,
  onContinue,
  onDraftChange,
  onReplaced,
}: {
  data: ItemStepData
  sessionId: number
  tutor: TutorThread
  onAnswered: (result: AnswerResult, response?: Record<string, unknown>) => void
  onContinue: () => void
  onDraftChange: (text: string, hintLevel: number) => void
  /** "Break it down" served other steps in this one's place (the page shows them). */
  onReplaced?: (next: Step) => void
}) {
  const { item } = data
  const info = data.interview!
  const kind = item.kind
  const plan = planOnly(info)
  // An AI-allowed round: a project to change with the assistant, not one function.
  const ai = info.ai_round ?? null
  const aiItem = ai ? { ...item, files: ai.files } : item
  // Back after "Break it down": the draft you had when you pressed it.
  const start = (): Answer =>
    (data.step.held_answer as Answer | undefined) ??
    (ai ? { files: ai.files } : CODE.includes(kind) && !plan ? { code: item.starter_code ?? '' } : {})
  const [marked, setResult] = useState<AnswerResult | null>(null)
  // Answered before you left and came back: the same marks again, with your answer in the box.
  const before = marked ? null : data.answer
  const result = marked ?? before?.result ?? null
  const kept = !data.step.answered || !!marked
  // Each turn of the exchange is kept if you click away before sending it (drafts.ts): the answer,
  // until it's sent (a follow-up already asked means it was), then each follow-up's reply.
  const [typed, setAnswer, clearAnswer] = useDraft<Answer>(
    !kept || info.follow_ups.length > 0 ? null : itemDraftKey(sessionId, data),
    start,
  )
  const given = before?.response as Answer | undefined
  const answer: Answer = given ? { ...start(), ...given, ...(ai && { files: { ...ai.files, ...given.files } }) } : typed
  const [followUps, setFollowUps] = useState(info.follow_ups)
  const turn = followUps.length > 0 && !result && !data.step.answered ? followUps[followUps.length - 1].n : undefined
  const [followText, setFollowText, clearFollowText] = useDraft<string>(
    turn === undefined ? null : itemDraftKey(sessionId, data, turn),
    () => '',
  )
  const [confidence, setConfidence] = useState<number | null>(null)
  useEffect(() => {
    if (!isBlank(answer, start())) onDraftChange(answer.code ?? answer.text ?? '', 0)
  }, [])
  const [submitting, setSubmitting] = useState(false)
  // Submitting takes two presses of the same button: a stray click only highlights it.
  const twoStep = useTwoStep()
  const waited = useWaitSeconds(submitting)
  const [error, setError] = useState<string | null>(null)
  const [hints, setHints] = useState(0)
  const [askOpen, setAskOpen] = useState(false)
  const [pairOpen, setPairOpen] = useState(false)
  const [breaking, setBreaking] = useState(false)
  // A key term's check (engine/key_terms.py): a new term's card first, then put away while you
  // answer (on screen, it would answer the question for you), and back with the marks.
  const [cardRead, setCardRead] = useState(false)
  const done = !!result || !!data.step.answered
  const reading = !!info.key_term && !info.key_term.got && !cardRead && !done
  const interviewer = useTutor(`interviewer:${item.id}`)
  // Both clocks carry on when you leave the question and come back.
  const activeKey = `${itemDraftKey(sessionId, data)}:active`
  const openKey = `${itemDraftKey(sessionId, data)}:open`
  const activeMs = useActiveTime(done ? null : activeKey)
  const elapsed = useElapsed(done ? null : openKey)
  const inFollowUp = followUps.length > 0 && !result
  const paused = useContext(StepPaused)
  const canHint = info.ladder?.tutor !== false && !ai

  const set = (a: Answer) => {
    twoStep.reset() // changing the answer cancels a half-made submit
    setAnswer(a)
    onDraftChange(a.code ?? a.text ?? '', hints)
  }

  const send = async (response: Record<string, unknown>, conf: number | null, dontKnow = false) => {
    if (submitting || result) return
    setSubmitting(true)
    setError(null)
    try {
      const r = await api.post<AnswerResult>(`/sessions/${sessionId}/answer`, {
        response,
        confidence: conf,
        duration_ms: Math.max(activeMs.current, 1000),
        dont_know: dontKnow,
        hints_used: hints,
      })
      activeMs.current = 0
      clearAnswer()
      clearFollowText()
      clearDraft(activeKey)
      if (r.followup) {
        setFollowUps((f) => [...f, { n: r.followup!.n, text: r.followup!.question }])
      } else {
        clearDraft(openKey)
        setResult(r)
        onAnswered(r, dontKnow || !followUps.length ? response : ai ? aiRoundResponse(aiItem, answer) : toResponse(kind, answer, plan))
        signalAnswer(r.score, dontKnow ? null : conf)
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSubmitting(false)
    }
  }

  // An AI round is ready once you've explained it (the files are what they are).
  const ready = ai ? !!answer.text?.trim() : answerReady(kind, answer, plan)
  const submitMain = (conf: number) => {
    if (!ready) return
    setConfidence(conf)
    send(ai ? aiRoundResponse(aiItem, answer) : toResponse(kind, answer, plan), conf)
  }

  // Stuck on a design question: small questions on its section first, then this one again.
  const breakDown = async () => {
    if (breaking || result) return
    setBreaking(true)
    setError(null)
    try {
      const next = await api.post<Step>(`/sessions/${sessionId}/break-down`, { answer })
      clearAnswer()
      onReplaced?.(next)
    } catch (e) {
      setError(errorText(e))
      setBreaking(false)
    }
  }

  const hint = () => {
    if (hints >= 4 || result) return
    const next = hints + 1
    // Asked first: a hint the tutor didn't take (it's still replying) isn't counted against the answer.
    const taken = tutor.send(next === 4 ? 'Give me the biggest hint you can without the full solution.' : 'Give me a hint.', {
      draft: answer.code ?? answer.text ?? '',
      hintLevel: next,
      onDone: (ok) => !ok && setHints(next - 1), // nor one that never arrived
    })
    if (!taken) return
    twoStep.reset() // a hint taken instead of a half-made submit cancels it
    setHints(next)
  }

  const { change, pickingReason, backToAnswer } = useAnswerKeys({
    on: !paused && !submitting && !done && !reading && !inFollowUp,
    item,
    draft: answer,
    setDraft: (d) => set({ ...answer, ...d }),
    onSure: (n) => ready && twoStep.press(`c${n}`, () => submitMain(n)),
    onDontKnow: () => twoStep.press('dk', () => send({}, null, true)),
    onHint: canHint ? hint : undefined,
  })

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge tone="accent">{info.round_name}</Badge>
        {info.ladder && (
          <Badge>
            {info.ladder.full ? 'In full' : `Rung ${info.ladder.rung} of 4`} · {info.ladder.name}
          </Badge>
        )}
        {info.stage_name && (
          <Badge>
            Stage {(info.stage ?? 0) + 1} of 5 · {info.stage_name}
          </Badge>
        )}
        <span className="text-muted">
          {info.source?.url ? (
            <a href={info.source.url} target="_blank" rel="noreferrer" className="hover:text-text">
              {provenanceLabel(info)}
            </a>
          ) : (
            provenanceLabel(info)
          )}
        </span>
        {info.resolve && <Badge tone="warn">Re-solve from scratch</Badge>}
        {info.key_term && <Badge>Key term · {info.key_term.name}</Badge>}
        {info.breakdown != null && <Badge>Breaking it down{info.breakdown && ` · ${info.breakdown}`}</Badge>}
        {info.ladder?.sitting ? <SittingClock sitting={info.ladder.sitting} running={!result} /> : <SoftTimer elapsedMs={elapsed} minutes={info.minutes} />}
      </div>

      {info.primer && (
        <details open className="border border-border bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-medium">How {ROUND_NAMES[info.round].toLowerCase()} answers are marked</summary>
          <div className="mt-2">
            <Markdown>{info.primer}</Markdown>
          </div>
        </details>
      )}

      {info.key_term && (reading || done) && <KeyTermCard term={info.key_term} />}
      {info.key_term && !reading && !done && (
        <p className="text-sm text-muted">The key term's card is put away while you answer: it comes back with your marks.</p>
      )}
      {reading && (
        <Button variant="primary" onClick={() => setCardRead(true)} autoFocus>
          Ask me the question
        </Button>
      )}
      {!reading && (
        <>
        {info.ladder && <LadderHelp ladder={info.ladder} answered={!!result} />}
        {info.key_terms && info.key_terms.length > 0 && <KeyTerms terms={info.key_terms} answered={!!result} />}

        {data.step.broken_down && !done && (
          <p className="text-sm text-muted">You've been through its parts: now put them together. Your draft is as you left it.</p>
        )}
        <Markdown>{item.prompt}</Markdown>
        {info.original && squash(info.original) !== squash(item.prompt) && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted">As you wrote it</summary>
            <p className="mt-1 border-l-2 border-border pl-3 whitespace-pre-wrap text-muted">{info.original}</p>
          </details>
        )}
        {info.linkout && (
          <a href={info.linkout.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 border border-border px-3 py-2 text-sm hover:border-border-strong">
            <ExternalLink className="h-4 w-4" /> Open {info.linkout.title} on LeetCode
          </a>
        )}

        {!result && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setAskOpen((o) => !o)} aria-expanded={askOpen}>
              <MessageCircleQuestion className="h-4 w-4" /> Ask the interviewer
            </Button>
            {info.ai_allowed && (
              <Button size="sm" variant="ghost" onClick={() => setPairOpen((o) => !o)} aria-expanded={pairOpen}>
                <Bot className="h-4 w-4" /> AI assistant
              </Button>
            )}
            {canHint && (
              <Button size="sm" variant="ghost" onClick={hint} disabled={hints >= 4} tip="The tutor's hint: counts like a hint">
                Hint{hints > 0 && ` (${hints})`} <kbd>H</kbd>
              </Button>
            )}
            {info.round === 'design' && info.ladder?.tutor !== false && !inFollowUp && !data.step.answered && (
              <Button size="sm" variant="ghost" onClick={breakDown} loading={breaking} tip="Small questions on this section first, then this question again with your draft">
                <ListTree className="h-4 w-4" /> {breaking ? 'Writing smaller questions…' : 'Break it down'}
              </Button>
            )}
          </div>
        )}
        {askOpen && (
          <div className="h-72 border border-border">
            <TutorPanel
              tutor={interviewer}
              title="Interviewer"
              intro="Ask about the problem: inputs, limits, what to return. The interviewer answers as they would in the room."
              placeholder="Ask a clarifying question…"
              note="Clarifying questions are free: the interviewer answers about the problem, never with hints."
              onClose={() => setAskOpen(false)}
              takeFocus
            />
          </div>
        )}
        {pairOpen && !result && (
          <AiAssistant itemId={item.id} draft={ai ? projectText(answer.files ?? ai.files) : (answer.code ?? '')} onClose={() => setPairOpen(false)} />
        )}

        {data.step.answered && !result ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 text-sm text-muted">
            You've answered this one: its marks are in your history.
            <Button variant="primary" onClick={onContinue} autoFocus>
              Next question
            </Button>
          </div>
        ) : ai ? (
          <AiRoundAnswer item={item} info={ai} sessionId={sessionId} draft={answer} setDraft={set} disabled={!!result || submitting} />
        ) : (
          <AnswerInput data={data} info={info} answer={answer} setAnswer={set} disabled={inFollowUp || !!result || submitting}
            pick={{ setDraft: change, pickingReason, onPickAnswer: backToAnswer }} />
        )}

        {followUps.map((f, i) => (
          <div key={f.n} className="space-y-2 border-l-2 border-accent pl-4">
            <p className="text-sm font-medium">
              <span className="eyebrow mr-2 text-muted">follow-up {i + 1}</span>
              {f.text}
            </p>
            {i === followUps.length - 1 && !result && (
              <>
                <textarea
                  aria-label={`Answer to follow-up ${i + 1}`}
                  className="field w-full px-3 py-2 text-sm"
                  rows={4}
                  value={followText}
                  onChange={(e) => setFollowText(e.target.value)}
                  autoFocus
                  {...AS_TYPED}
                />
                <Button
                  variant="primary"
                  disabled={!followText.trim()}
                  loading={submitting}
                  onClick={() => send({ text: followText }, confidence ?? 3)}
                >
                  Answer the follow-up
                </Button>
              </>
            )}
          </div>
        ))}

        {!result && !inFollowUp && !data.step.answered && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Submit as</span>
            {CONFIDENCE.map((c) => (
              <Button
                key={c.value}
                size="sm"
                disabled={!ready}
                loading={submitting && confidence === c.value}
                onClick={() => twoStep.press(`c${c.value}`, () => submitMain(c.value))}
                className={clsx(twoStep.armed === `c${c.value}` && ARMED)}
                aria-pressed={twoStep.armed === `c${c.value}`}
              >
                <kbd className="border-current/30 bg-transparent text-current">{c.value}</kbd> {c.label}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => twoStep.press('dk', () => send({}, null, true))}
              disabled={submitting}
              className={clsx(twoStep.armed === 'dk' && ARMED)}
              aria-pressed={twoStep.armed === 'dk'}
            >
              <kbd>0</kbd> I don't know
            </Button>
            <ArmedNote armed={twoStep.armed}>Press it again to submit, or Esc to cancel.</ArmedNote>
          </div>
        )}
        {submitting && !result && (
          <p role="status" className="text-sm text-muted">
            {waitingText(waited, {
              now: 'The interviewer is thinking…',
              slow: 'Still thinking: a long answer takes a little while to read.',
              long: 'Still thinking. Your answer is kept here: it can take a minute or two when Claude is busy.',
            })}
          </p>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        {result?.held && <HeldAnswer onContinue={onContinue} />}
        {result && !result.held && <InterviewMarks result={result} info={info} kind={kind} language={item.language} midway={data.step.unit_end === false} onContinue={onContinue} />}
        </>
      )}
    </div>
  )
}

/** What the ladder shows beside a question: what's settled in earlier sections, then the guide to
 * this one (lower rungs) or only its checklist (rung 3). Folded away once you've answered. */
/** A key term's card, above the question that checks it: open while you haven't got it yet. */
export function KeyTermCard({ term }: { term: KeyTerm }) {
  return (
    <details open={!term.got} className="border border-border bg-surface p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        {term.got ? 'Key term (you’ve got this one): ' : 'New key term: '}
        {term.name}
      </summary>
      <div className="mt-2">
        <Markdown className="prose-sm!">{term.card}</Markdown>
        {term.note && <TermNote note={term.note} />}
      </div>
    </details>
  )
}

/** How this profile's business uses a shared term. */
function TermNote({ note }: { note: string }) {
  return (
    <div className="mt-2 border-l-2 border-border pl-3">
      <p className="eyebrow mb-1 text-muted">here</p>
      <Markdown className="prose-sm!">{note}</Markdown>
    </div>
  )
}

/** The key terms a design question leans on, to look back at while answering. */
export function KeyTerms({ terms, answered }: { terms: KeyTerm[]; answered: boolean }) {
  const missing = terms.filter((t) => !t.got)
  return (
    <details className="border border-border p-3 text-sm" open={missing.length > 0 && !answered}>
      <summary className="cursor-pointer font-medium">
        Key terms for this question
        {missing.length > 0 && <span className="text-muted"> · {missing.length} not got yet</span>}
      </summary>
      <div className="mt-2 space-y-3">
        {terms.map((t) => (
          <div key={t.id}>
            <p className="flex items-center gap-1.5 font-medium">
              {t.got ? <CheckCircle2 className="h-3.5 w-3.5 text-good" aria-label="got" /> : <CircleDot className="h-3.5 w-3.5 text-warn" aria-label="not got yet" />}
              {t.name}
            </p>
            <Markdown className="prose-sm! text-muted">{t.card}</Markdown>
            {t.note && <TermNote note={t.note} />}
          </div>
        ))}
      </div>
    </details>
  )
}

export function LadderHelp({ ladder, answered }: { ladder: LadderInfo; answered: boolean }) {
  const { guide, checklist, context, givens } = ladder
  if (!guide && !checklist.length && !context.length && !givens) return null
  return (
    <div className="space-y-3">
      {givens && (
        <div className="border-l-2 border-border pl-3 text-sm">
          <p className="eyebrow mb-1 text-muted">already settled</p>
          <Markdown className="prose-sm!">{givens}</Markdown>
        </div>
      )}
      {context.length > 0 && (
        <details className="border border-border p-3 text-sm" open={!ladder.timed && !answered}>
          <summary className="cursor-pointer font-medium">
            Earlier sections {context[0].yours ? '(your answers)' : '(given: take these as settled)'}
          </summary>
          {context.map((c) => (
            <div key={c.name} className="mt-2">
              <p className="eyebrow text-muted">{c.name}</p>
              <Markdown className="prose-sm!">{c.text}</Markdown>
            </div>
          ))}
        </details>
      )}
      {guide ? (
        <details className="border border-border bg-surface p-4 text-sm" open={!answered}>
          <summary className="cursor-pointer font-medium">Guide: {guide.name}</summary>
          <div className="mt-2 space-y-3">
            {guide.goal && <p>{guide.goal}</p>}
            {guide.skeleton.length > 0 && (
              <div>
                <p className="eyebrow mb-1 text-muted">an outline of a good answer</p>
                <ol className="list-decimal space-y-1 pl-5">
                  {guide.skeleton.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              </div>
            )}
            <Checklist items={guide.checklist} />
            {guide.pitfalls.length > 0 && (
              <div>
                <p className="eyebrow mb-1 text-muted">common mistakes</p>
                <ul className="list-disc space-y-1 pl-5 text-muted">
                  {guide.pitfalls.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      ) : (
        checklist.length > 0 && (
          <details className="border border-border p-3 text-sm" open={!answered}>
            <summary className="cursor-pointer font-medium">Checklist</summary>
            <div className="mt-2">
              <Checklist items={checklist} />
            </div>
          </details>
        )
      )}
    </div>
  )
}

function Checklist({ items }: { items: string[] }) {
  if (!items.length) return null
  return (
    <div>
      <p className="eyebrow mb-1 text-muted">check before you submit</p>
      <ul className="space-y-1">
        {items.map((c) => (
          <li key={c} className="flex gap-2">
            <CircleDot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
            {c}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The top rung's clock: one for the whole sitting (a design question's five sections share it).
 * Like the soft timer, it never cuts you off. */
export function SittingClock({ sitting, running }: { sitting: { started_at: string; minutes: number }; running: boolean }) {
  const started = new Date(sitting.started_at).getTime()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(t)
  }, [running])
  const m = Math.max(0, Math.floor((now - started) / 60_000))
  const over = m >= sitting.minutes
  return (
    <Tip text="The whole sitting, against the interview's time" className={clsx('ml-auto items-center gap-1 font-mono', over ? 'text-warn' : 'text-faint')}>
      <Clock className="h-3.5 w-3.5" aria-hidden /> {m} / {sitting.minutes} min, whole question
    </Tip>
  )
}

/** Time with this question open, kept under `key` so it carries on when you leave and come back (time
 * away doesn't count). It stops once it's marked (no key). */
function useElapsed(key: string | null): number {
  const [start] = useState(() => Date.now() - ((key !== null && readDraft<number>(key)) || 0))
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (key === null) return
    const t = window.setInterval(() => {
      setNow(Date.now())
      writeDraft(key, Date.now() - start)
    }, 15_000)
    return () => window.clearInterval(t)
  }, [key, start])
  return now - start
}

/** Elapsed time against the company's usual time for this question: it never cuts you off. */
export function SoftTimer({ elapsedMs, minutes }: { elapsedMs: number; minutes: number }) {
  const m = Math.floor(elapsedMs / 60_000)
  const over = m >= minutes
  return (
    <Tip text="The usual time for this in the interview: you're never cut off" className={clsx('ml-auto items-center gap-1 font-mono', over ? 'text-warn' : 'text-faint')}>
      <Clock className="h-3.5 w-3.5" aria-hidden /> {m} / {minutes} min
    </Tip>
  )
}

function AnswerInput({
  data,
  info,
  answer,
  setAnswer,
  disabled,
  pick,
}: {
  data: ItemStepData
  info: InterviewInfo
  answer: Answer
  setAnswer: (a: Answer) => void
  disabled: boolean
  /** Picking from options, by click or by letter (useAnswerKeys). */
  pick: Pick<Parameters<typeof ItemInput>[0], 'setDraft' | 'pickingReason' | 'onPickAnswer'>
}) {
  const { item } = data
  if (QUICK.includes(item.kind)) return <ItemInput item={item} draft={answer} disabled={disabled} topic={data.topic} {...pick} />
  if (CODE.includes(item.kind)) return <CodeAnswer data={data} info={info} answer={answer} setAnswer={setAnswer} disabled={disabled} />
  return (
    <div className="space-y-3">
      <textarea
        aria-label="Your answer"
        className="field w-full px-3 py-2 text-sm"
        rows={info.round === 'design' ? 10 : 6}
        value={answer.text ?? ''}
        onChange={(e) => setAnswer({ ...answer, text: e.target.value })}
        disabled={disabled}
        placeholder="Answer as you would aloud: the core idea first, then how and why."
        {...AS_TYPED}
      />
      {info.round === 'design' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <textarea
            aria-label="Diagram (Mermaid)"
            className="field w-full px-3 py-2 font-mono text-xs"
            rows={8}
            value={answer.diagram ?? ''}
            onChange={(e) => setAnswer({ ...answer, diagram: e.target.value })}
            disabled={disabled}
            placeholder={'Optional diagram, in Mermaid:\nflowchart LR\n  client --> api --> db'}
            {...AS_TYPED}
          />
          <DiagramPreview code={answer.diagram ?? ''} />
        </div>
      )}
    </div>
  )
}

/** The Mermaid diagram as you type, drawn once you pause. */
function DiagramPreview({ code }: { code: string }) {
  const [shown, setShown] = useState(code)
  useEffect(() => {
    const t = window.setTimeout(() => setShown(code), 600)
    return () => window.clearTimeout(t)
  }, [code])
  if (!shown.trim()) return <div className="flex items-center justify-center border border-dashed border-border text-xs text-faint">The diagram shows here</div>
  return (
    <div className="overflow-auto border border-border p-2" data-testid="diagram-preview">
      <MermaidDiagram code={shown} typing />
    </div>
  )
}

type RunResult = Parameters<typeof RunOutput>[0]['result']

function CodeAnswer({
  data,
  info,
  answer,
  setAnswer,
  disabled,
}: {
  data: ItemStepData
  info: InterviewInfo
  answer: Answer
  setAnswer: (a: Answer) => void
  disabled: boolean
}) {
  const { item } = data
  const code = answer.code ?? ''
  const run = useRun<RunResult>(code)
  const canRun = info.can_run_code && item.kind !== 'linkout'
  const field = (key: 'approach' | 'complexity' | 'edge_cases', label: string, placeholder: string, rows = 2) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-muted">{label}</span>
      <textarea
        aria-label={label}
        className="field w-full px-3 py-2 text-sm"
        rows={rows}
        value={answer[key] ?? ''}
        onChange={(e) => setAnswer({ ...answer, [key]: e.target.value })}
        disabled={disabled}
        placeholder={placeholder}
        {...AS_TYPED}
      />
    </label>
  )
  if (planOnly(info))
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted">The plan only, no code: say how you'd solve it, as you would first in the interview.</p>
        {field('approach', 'Approach', 'Clarify the input, then the brute force and its cost, then the better idea and why it works', 5)}
        {field('complexity', 'Complexity', 'Time and space of the better idea, saying what n is')}
      </div>
    )
  return (
    <div className="space-y-3">
      {field('approach', 'Approach', 'The brute force, then the better idea, before you code', 3)}
      <OnDemand waiting={<div className="h-[300px] border border-border bg-surface-2" />}>
        <CodeEditor value={code} onChange={(typed) => setAnswer({ ...answer, code: typed })} readOnly={disabled} height={300} language={item.language ?? 'python'} />
      </OnDemand>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('complexity', 'Complexity', 'Time and space, of what you wrote')}
        {field('edge_cases', 'Edge cases and tests', 'What could break it, and a test you walked through')}
      </div>
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {canRun ? (
            <>
              <Button size="sm" onClick={() => run.run(() => api.post('/code/run', { code, item_id: item.id }))} loading={run.running}>
                <Play className="h-3.5 w-3.5" /> {info.has_examples ? 'Run the examples' : 'Run'}
              </Button>
              <span>Marked on hidden tests when you submit.</span>
            </>
          ) : (
            <span>
              {item.kind === 'linkout'
                ? 'Solve it on LeetCode, then paste your code here.'
                : `${info.company}'s interviews don't run code: reason it through, then submit.`}
            </span>
          )}
        </div>
      )}
      {!disabled && <Ran run={run}>{(result) => <RunOutput result={result} />}</Ran>}
    </div>
  )
}

/** The mark for the whole exchange: the verdict, each point (grouped under the follow-up it was
 * asked in; points above the current strictness shown but not counted), the tests, the model
 * answer (always), and what comes next. */
export function InterviewMarks({
  result,
  info,
  kind,
  language,
  midway = false,
  onContinue,
}: {
  result: AnswerResult
  info: InterviewInfo
  kind: string
  /** The language its code is in, for the model answer's colours. */
  language?: string
  /** More sections of this question follow (a ladder unit under way). */
  midway?: boolean
  onContinue: () => void
}) {
  const f = result.feedback
  const score = result.score ?? 0
  const right = score >= CORRECT_SCORE
  const points = f.points ?? []
  const groups = new Map<number | null, InterviewPointMark[]>()
  for (const p of points) groups.set(p.under ?? null, [...(groups.get(p.under ?? null) ?? []), p])
  const verdict = f.verdict === 'dont_know' ? "That's fine: here's how to answer it" : right ? 'A strong answer' : score >= PARTLY_SCORE ? 'Partly there' : 'Not yet'
  return (
    <div className="animate-step-in space-y-4 border-t border-border pt-4">
      <div className={clsx('flex flex-wrap items-center gap-3 border p-3', right ? 'border-good text-good' : score >= PARTLY_SCORE ? 'border-warn text-warn' : 'border-bad text-bad')}>
        {right ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
        <span className="font-medium">{verdict}</span>
        <span className="ml-auto font-mono text-sm">{Math.round(score * 100)}%</span>
      </div>
      {f.feedback && <Markdown>{f.feedback}</Markdown>}
      {f.over_time && (
        <p className="text-sm text-warn">
          {f.over_time.minutes} minutes against the usual {f.over_time.budget}: in the interview, aim to be quicker.
        </p>
      )}
      {f.tests && f.tests.length > 0 && <TestList tests={f.tests} passed={f.passed ?? 0} total={f.total ?? 0} error={f.error} />}
      {[...groups.entries()].map(([under, ps]) => (
        <div key={String(under)} className="space-y-1.5">
          <p className="eyebrow text-muted">{under === null ? 'your answer' : `follow-up ${under + 1}`}</p>
          <ul className="space-y-1.5">
            {ps.map((p) => (
              <li key={p.point} className={clsx('flex gap-2 text-sm', p.counted === false && 'opacity-50')}>
                <PointIcon met={p.met} />
                <span className="min-w-0 flex-1">
                  {p.point}
                  {p.note && <span className="block text-xs text-muted">{p.note}</span>}
                </span>
                {p.tier && (
                  <Tip className="shrink-0 font-mono text-xs text-faint" text={p.counted === false ? 'Not counted yet: marking gets stricter as your marks improve' : undefined}>
                    {TIER[p.tier]}
                    {p.counted === false && ' · later'}
                  </Tip>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {f.reference_answer && (
        <details open className="border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Model answer</summary>
          <div className="mt-2 text-sm">
            <ModelAnswer text={f.reference_answer} kind={kind} language={language} />
          </div>
          {(f.follow_up_answers ?? []).map((a) => (
            <div key={a.question} className="mt-3 text-sm">
              <p className="font-medium">{a.question}</p>
              <Markdown>{a.answer}</Markdown>
            </div>
          ))}
        </details>
      )}
      {f.explanation && (
        <div className="text-sm text-muted">
          <Markdown>{f.explanation}</Markdown>
        </div>
      )}
      <div className="space-y-1 text-sm text-muted">
        {result.ladder?.moved === 'up' && (
          <p className="text-good">
            Up a rung: {result.ladder.name.toLowerCase()} from now on (rung {result.ladder.rung} of 4).
          </p>
        )}
        {result.ladder?.moved === 'down' && (
          <p>
            Back a rung to {result.ladder.name.toLowerCase()} (rung {result.ladder.rung} of 4), to firm it up before going on.
          </p>
        )}
        {midway && info.ladder?.pausable && <p>More sections of this question come next. If you end the drill here, it picks up from the next section.</p>}
        {result.interview?.raised && (
          <p>Marking for {ROUND_NAMES[info.round].toLowerCase()} gets stricter now: your answers have been consistently right.</p>
        )}
        {(result.learned ?? []).map((l) => (
          <p key={`${l.topic_id}:${l.level}`} className="text-good">
            {l.name}: level {l.level} learned.
          </p>
        ))}
        {result.teaching && (
          <p>
            Next: the lesson on <strong>{result.teaching.name}</strong>, then a similar question.
          </p>
        )}
        {result.interview?.next_resolve && (
          <p className="inline-flex items-center gap-1">
            <RotateCcw className="h-3.5 w-3.5" /> Back to re-solve from scratch on{' '}
            {new Date(result.interview.next_resolve).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}.
          </p>
        )}
      </div>
      <Button variant="primary" onClick={onContinue} autoFocus>
        Next question <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
      </Button>
    </div>
  )
}

function PointIcon({ met }: { met: InterviewPointMark['met'] }) {
  if (met === 'yes') return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-good" aria-label="met" />
  if (met === 'mostly') return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-good/70" aria-label="mostly met" />
  if (met === 'partly') return <CircleDot className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-label="partly" />
  return <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-bad" aria-label="missed" />
}
