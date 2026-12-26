import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, CheckCircle2, Clock, Code2, Eye, Lightbulb, NotebookPen, PlayCircle, Sparkles, Target, Trophy, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, errorText, type CustomRecap, type FindingStrength, type Finding, type GraphData, type HelpKind, type Lesson, type LeetCodeProblem, type LessonPart, type LessonVideo, type PrepStatus, type SessionSummary, type StatusData, type Step, type Today, type TopicRef, type WorkedExample } from '../../api'
import { IgniteBrain } from '../../brain/IgniteBrain'
import { useBrainDrawable } from '../../brain/stage'
import { Markdown } from '../Markdown'
import { WhyLink } from '../WhyLink'
import { guideSeen } from '../../guide/sections'
import { CLOUD } from '../../mode'
import { acting, typing, usePageKeys } from '../../focus'
import { NoteComposer, NotesByLevel } from '../notes/Notes'
import { MathTextarea } from '../math/MathTextarea'
import { useWriteAhead } from '../Preparation'
import { stepScope, textKey, useDraft } from '../../drafts'
import { StepPaused } from './paused'
import { MockDebrief } from './Mock'
import { LessonNewToMe } from './Catchup'
import { byPart, PartClarifications, useClarifications } from './Clarifications'
import { PartHelp } from './LessonHelp'

import { Badge, Button, ErrorBox, LEVEL_NAMES, LinkButton, ProgressBar, StreakFlame, useAfter, useCountUp } from '../ui'
import { duration, useStartCustom } from '../../customSession'
import { CustomLength } from '../CustomLength'
import { about } from '../../sessionLength'
import { plural } from '../../text'

/** A topic level first mastered during this session (tallied by the session page). */
export type MasteredLevel = { topic: string; topicId: string; level: number }

type LessonData = Extract<Step, { type: 'lesson' }>
type ExplainData = Extract<Step, { type: 'explain' }>

export function LessonStep({
  data,
  sessionId,
  onContinue,
  onAsk,
  onWide,
}: {
  data: LessonData
  sessionId: number
  onContinue: () => void
  /** Ask the tutor about this part (a help card's "Ask the tutor about this"). */
  onAsk?: (message: string) => void
  /** Help is open in its side sheet: the page makes room for it. */
  onWide?: (wide: boolean) => void
}) {

  const { lesson } = data
  const parts = lesson.parts ?? []
  const index = data.step.part ?? 0
  const part = parts[index]
  const last = index >= parts.length - 1
  // An earlier part, reopened to look back at (the session stays on this one). Each part is its
  // own mount (keyed by the session page), so this starts empty.
  const [lookingBack, setLookingBack] = useState<number | null>(null)
  const paused = useContext(StepPaused)
  // "Some of this was new to me": while its panel (then its plan) is up, Enter is theirs.
  const [catchingUp, setCatchingUp] = useState(false)
  // Tutor answers you kept under this lesson's parts ("Add to the lesson").
  const kept = byPart(useClarifications(data.topic.id, data.step.level).data ?? [], parts.map((p) => p.skill))
  const newToMe = (p: number | null) =>
    !CLOUD && (
      <div>
        <LessonNewToMe
          sessionId={sessionId}
          lessonId={data.lesson_id}
          part={p}
          open={catchingUp}
          setOpen={setCatchingUp}
          onStart={onContinue}
          shortcut={lookingBack === null}
        />
      </div>
    )

  // Enter continues, as it does after a question (not while writing a note).
  usePageKeys((e) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.shiftKey) return
    if (acting(e.target)) return // Enter there is that control's own (a button, a link, a note)
    e.preventDefault()
    if (lookingBack !== null) setLookingBack(null)
    else onContinue()
  }, !paused && !catchingUp)

  if (lookingBack !== null && parts[lookingBack])
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">Lesson</Badge>
          <span className="text-sm text-muted">
            Looking back: part {lookingBack + 1} of {parts.length} · {parts[lookingBack].skill}
          </span>
        </div>
        <h2 className="text-xl font-semibold">{parts[lookingBack].skill}</h2>
        <PartView part={parts[lookingBack]} />
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button variant="primary" onClick={() => setLookingBack(null)}>
            Back to part {index + 1} <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
          </Button>
          {lookingBack > 0 && (
            <Button variant="ghost" onClick={() => setLookingBack(lookingBack - 1)}>
              <ArrowLeft className="h-4 w-4" /> Part {lookingBack}
            </Button>
          )}
        </div>
      </div>
    )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">Lesson</Badge>
        <Badge>
          L{data.step.level} · {LEVEL_NAMES[data.step.level]}
        </Badge>
        {part && (
          <span className="flex items-center gap-2 text-sm text-muted">
            {parts.length > 1 && (
              <span className="w-16 shrink-0">
                <ProgressBar value={(index + 1) / parts.length} />
              </span>
            )}
            Part {index + 1} of {parts.length} · {part.skill}
          </span>
        )}
        {index > 0 && (
          <button
            type="button"
            onClick={() => setLookingBack(index - 1)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-accent hover:text-accent"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Part {index}
          </button>
        )}
        {!part && <span className="text-sm text-muted">{data.topic.track}</span>}
      </div>
      {index === 0 && !!data.my_notes?.length && (
        <details className="rounded-xl border border-accent/30 p-4" open={data.step.level > 1}>
          <summary className="cursor-pointer text-sm font-medium">
            <NotebookPen className="mr-1.5 inline h-4 w-4 text-accent" />
            Your notes on this topic ({data.my_notes.length}): read them first, this lesson builds on them
          </summary>
          <div className="mt-3">
            <NotesByLevel notes={data.my_notes} topic={data.topic} />
          </div>
        </details>
      )}
      {part ? (
        <>
          {index === 0 && <LessonIntro lesson={lesson} tryFirst={data.style === 'try_first'} />}
          {index > 0 && <h2 className="text-xl font-semibold">{part.skill}</h2>}
          <PartHelp
            lessonId={data.lesson_id}
            topicId={data.topic.id}
            level={data.step.level}
            part={index}
            skill={part.skill}
            shortcut={lookingBack === null && !catchingUp}
            onOpenChange={onWide}
            onAsk={onAsk}
            onCatchUp={() => setCatchingUp(true)}
            sessionId={sessionId}
          >
            <PartView part={part} />
            <PartClarifications items={kept.of(part.skill)} />
          </PartHelp>

          {last && <PartClarifications items={kept.leftover} heading="From earlier versions of this lesson" />}
          {newToMe(index)}
          <NoteComposer key={index} topic={data.topic} level={data.step.level} part={part.skill} title="Add to my notes" />
          {last && <WrapUp lesson={lesson} />}
          {last && data.video && <VideoSuggestion video={data.video} />}
          {last && data.leetcode && <LeetCodeSuggestion problem={data.leetcode} />}
        </>
      ) : (
        <>
          <PartHelp
            lessonId={data.lesson_id}
            topicId={data.topic.id}
            level={data.step.level}
            part={null}
            skill=""
            shortcut={!catchingUp}
            onOpenChange={onWide}
            onAsk={onAsk}
            onCatchUp={() => setCatchingUp(true)}
            sessionId={sessionId}
          >
            <LessonBody lesson={lesson} topic={data.topic} tryFirst={data.style === 'try_first'} />
          </PartHelp>
          <PartClarifications items={[...kept.whole, ...kept.leftover]} />

          {newToMe(null)}
          {data.video && <VideoSuggestion video={data.video} />}
          {data.leetcode && <LeetCodeSuggestion problem={data.leetcode} />}
        </>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button variant="primary" onClick={onContinue}>
          {part?.item_ids?.length ? 'Try a question on this' : part && !last ? 'Next part' : 'Start practising'}{' '}
          <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
        </Button>
        <span className="text-sm text-muted">
          {part && !last
            ? 'One small skill at a time: a quick question on each part before the next.'
            : "You won't see this lesson again before its questions, but you can reopen it from any of them with the Lesson button."}
        </span>
      </div>
    </div>
  )
}

/** One short video after the lesson: the same idea from another angle. */
function VideoSuggestion({ video }: { video: LessonVideo }) {
  return (
    <a
      href={video.url}
      target="_blank"
      rel="noreferrer"
      className="flex items-start gap-3 rounded-xl border border-border p-4 hover:border-accent/50"
    >
      <PlayCircle className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
      <span className="min-w-0 text-sm">
        <span className="font-medium">Watch: {video.title}</span>
        <span className="text-muted">
          {video.author && ` · ${video.author}`}
          {video.est_minutes && ` · ${video.est_minutes} min`}
        </span>
        {video.why && <span className="mt-0.5 block text-muted">{video.why}</span>}
      </span>
    </a>
  )
}

/** A LeetCode problem on the pattern this lesson teaches (solved in a session or on Practice → LeetCode). */
function LeetCodeSuggestion({ problem }: { problem: LeetCodeProblem }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border p-4 text-sm">
      <Code2 className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
      <span className="min-w-0">
        <span className="font-medium">Try it on LeetCode: </span>
        <a href={problem.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
          {problem.title}
        </a>
        <span className="text-muted"> · {problem.difficulty} · {problem.pattern}</span>
        <span className="mt-0.5 block text-muted">
          A daily session brings one in every other day or so; to do it sooner, solve it and paste your solution under{' '}
          <Link to="/practice/leetcode" className="text-accent hover:underline">Practice → LeetCode</Link> for a review.
          It comes back later to re-solve from scratch.
        </span>
      </span>
    </div>
  )
}

/** A lesson you studied before, reopened above a practice question. Each part can be "new to
 * me" too (`newToMe`): its catch-up comes first, then the part, then the question you were on. */
export function LessonPanel({
  topic,
  level,
  onClose,
  newToMe,
  onShown,
  startHelp,
  onHelpOpen,
}: {
  topic: TopicRef
  level: number
  onClose: () => void
  /** Open help on this part with this kind written (the nudge after a missed lesson question). */
  startHelp?: { part: number; kind: HelpKind } | null

  newToMe?: { sessionId: number; onStart: () => void; onOpenChange: (open: boolean) => void }
  /** Told which lesson is open (null once closed), so the tutor can keep a reply under one of its parts. */
  onShown?: (shown: { lessonId: number; level: number; parts: string[] } | null) => void
  /** A part's help sheet is open (one part's at a time): the page makes room for it. */
  onHelpOpen?: (open: boolean) => void
}) {
  const lesson = useQuery({
    queryKey: ['lesson', topic.id, level],
    queryFn: () => api.get<{ lesson: Lesson; lesson_id: number }>(`/lessons/${topic.id}/${level}`),
    staleTime: Infinity,
  })
  // Which part's panel is open (-1: a lesson without parts); one at a time.
  const [open, setOpen] = useState<number | null>(null)
  const onOpenChange = newToMe?.onOpenChange
  useEffect(() => {
    onOpenChange?.(open !== null)
  }, [open, onOpenChange])
  useEffect(() => () => onOpenChange?.(false), [onOpenChange])
  const lessonId = lesson.data?.lesson_id
  const skills = (lesson.data?.lesson.parts ?? []).map((p) => p.skill)
  const skillKey = skills.join('\n')
  useEffect(() => {
    if (lessonId !== undefined) onShown?.({ lessonId, level, parts: skillKey ? skillKey.split('\n') : [] })
  }, [lessonId, level, skillKey, onShown])
  useEffect(() => () => onShown?.(null), [onShown])
  const kept = byPart(useClarifications(topic.id, level).data ?? [], skills)
  // Which part's help sheet is open: opening another's closes it.
  const [helpAt, setHelpAt] = useState<number | null>(null)
  const partCount = skills.length
  const helpFor = useMemo(
    () => Array.from({ length: partCount }, (_, i) => (o: boolean) => setHelpAt((now) => (o ? i : now === i ? null : now))),
    [partCount],
  )
  useEffect(() => {
    onHelpOpen?.(helpAt !== null)
  }, [helpAt, onHelpOpen])
  useEffect(() => () => onHelpOpen?.(false), [onHelpOpen])
  const button = (p: number) =>
    newToMe && lessonId !== undefined && !CLOUD && (open === null || open === p) ? (
      <LessonNewToMe
        sessionId={newToMe.sessionId}
        lessonId={lessonId}
        part={p < 0 ? null : p}
        open={open === p}
        setOpen={(o) => setOpen(o ? p : null)}
        onStart={newToMe.onStart}
      />
    ) : null
  return (
    <section className="rounded-xl border border-accent/30 p-5">
      <div className="mb-4 flex items-center gap-2">
        <Badge tone="accent">Lesson</Badge>
        <Badge>
          L{level} · {LEVEL_NAMES[level]}
        </Badge>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto inline-flex items-center gap-1 text-xs text-muted hover:text-accent"
        >
          <X className="h-3.5 w-3.5" /> Close
        </button>
      </div>
      {lesson.isPending && <p className="text-sm text-muted">Opening the lesson…</p>}
      {lesson.error && <p className="text-sm text-bad">Couldn't open the lesson: {errorText(lesson.error)}</p>}
      {lesson.data && (
        <LessonBody
          lesson={lesson.data.lesson}
          topic={topic}
          wrapPart={(i, node) =>
            lessonId === undefined ? node : (
              <PartHelp
                lessonId={lessonId}
                topicId={topic.id}
                level={level}
                part={i}
                skill={skills[i]}
                open={helpAt === i}
                onOpenChange={helpFor[i]}
                start={startHelp?.part === i ? startHelp.kind : undefined}
                onCatchUp={newToMe && !CLOUD ? () => setOpen(i) : undefined}

              >
                {node}
              </PartHelp>
            )
          }
          afterPart={(i) => (

            <>
              <PartClarifications items={kept.of(skills[i])} />
              {button(i)}
            </>
          )}
        />
      )}
      {lesson.data && (
        <div className="mt-4 space-y-3">
          <PartClarifications items={[...kept.whole, ...kept.leftover]}
            heading={skills.length && kept.leftover.length ? 'From earlier versions of this lesson' : undefined} />
          {!skills.length && button(-1)}
        </div>
      )}
    </section>
  )
}

function LessonIntro({ lesson, tryFirst }: { lesson: Lesson; tryFirst: boolean }) {
  return (
    <>
      <div>
        <h2 className="text-xl font-semibold">{lesson.title}</h2>
        <p className="mt-1 text-muted">{lesson.hook}</p>
      </div>
      {tryFirst && (
        <p className="rounded-lg bg-accent-soft p-3 text-sm">
          Compare this with your attempt: what did you get right, and where did your thinking differ? <WhyLink id="try-first" />
        </p>
      )}
    </>
  )
}

/** One part of a lesson: a short explanation of one skill, then a worked example. */
export function PartView({ part }: { part: LessonPart }) {
  return (
    <>
      <Markdown>{part.explanation_md}</Markdown>
      <WorkedExampleView example={part.worked_example} />
    </>
  )
}

function WorkedExampleView({ example }: { example: WorkedExample }) {
  const [revealedWhy, setRevealedWhy] = useState<Set<number>>(new Set())
  return (
    <section className="surface rounded-xl border border-border p-5 shadow-card">
      <h3 className="flex items-center gap-2 font-semibold">
        <Lightbulb className="h-4 w-4 text-accent" /> Worked example
      </h3>
      <div className="mt-2">
        <Markdown>{example.problem}</Markdown>
      </div>
      <ol className="relative mt-5 space-y-6 before:absolute before:top-3 before:bottom-3 before:left-[13px] before:w-0.5 before:rounded-full before:bg-linear-to-b before:from-accent/50 before:to-accent/10">
        {example.steps.map((s, i) => (
          <li key={i} className="relative pl-10">
            <span className="absolute top-0 left-0 grid h-7 w-7 place-items-center rounded-full border-2 border-accent/50 bg-surface text-xs font-semibold text-accent shadow-card">
              {i + 1}
            </span>
            <p className="mb-1 flex flex-wrap items-center gap-2 pt-1 text-xs font-medium tracking-wide text-muted uppercase">
              Step {i + 1}
              {s.subgoal && <span className="rounded bg-accent/10 px-1.5 py-0.5 normal-case tracking-normal text-accent">{s.subgoal}</span>}
            </p>
            <Markdown>{s.step}</Markdown>
            <div className="mt-2 rounded-lg border border-border bg-surface-2 p-3 text-sm">
              <Markdown className="prose-sm! font-medium [&_p]:my-0">{s.why_prompt}</Markdown>
              <div
                className={clsx(
                  'grid transition-[grid-template-rows,opacity] duration-300 ease-out',
                  revealedWhy.has(i) ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
                )}
                aria-hidden={!revealedWhy.has(i)}
              >
                <div className="overflow-hidden">
                  <div className="mt-2 text-muted">
                    <Markdown>{s.why_answer}</Markdown>
                  </div>
                </div>
              </div>
              {!revealedWhy.has(i) && (
                <button
                  className="mt-2 flex items-center gap-1 text-xs text-accent hover:underline"
                  onClick={() => setRevealedWhy(new Set(revealedWhy).add(i))}
                >
                  <Eye className="h-3 w-3" /> Answer it in your head first, then reveal
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {example.final_answer && (
        <div className="mt-4">
          <p className="text-sm font-medium text-muted">Result</p>
          <Markdown>{example.final_answer}</Markdown>
        </div>
      )}
    </section>
  )
}

/** How well a finding holds up, in plain words, with a status colour. */
export const STRENGTH: Record<FindingStrength, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  established: { label: 'Well established', tone: 'good' },
  mixed: { label: 'Mixed evidence', tone: 'warn' },
  contested: { label: 'Contested', tone: 'warn' },
  failed_to_replicate: { label: "Didn't replicate", tone: 'bad' },
}

/** The research a theory lesson rests on, each finding labelled with how well it holds up. */
export function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) return null
  return (
    <section aria-labelledby="findings-heading">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 id="findings-heading" className="font-semibold">What the evidence says</h3>
        <WhyLink id="evidence" />
      </div>
      <ul className="space-y-2 text-sm">
        {findings.map((f) => (
          <li key={f.claim} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
            <Badge tone={STRENGTH[f.strength]?.tone ?? 'warn'} className="shrink-0 self-start">
              {STRENGTH[f.strength]?.label ?? f.strength}
            </Badge>
            <span>
              {f.claim} <span className="text-muted">({f.source})</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function WrapUp({ lesson }: { lesson: Lesson }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {lesson.findings?.length ? (
        <div className="md:col-span-2">
          <Findings findings={lesson.findings} />
        </div>
      ) : null}
      <section>
        <h3 className="mb-2 font-semibold">Key takeaways</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {lesson.key_takeaways.map((k) => (
            <li key={k}>
              <Markdown className="prose-sm! [&_p]:my-0">{k}</Markdown>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">Common mistakes</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {lesson.common_mistakes.map((k) => (
            <li key={k}>
              <Markdown className="prose-sm! [&_p]:my-0">{k}</Markdown>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

/** The whole lesson at once (reopened, or one written before lessons came in parts). */
export function LessonBody({
  lesson,
  topic,
  tryFirst = false,
  afterPart,
  wrapPart,
}: {
  lesson: Lesson
  topic: TopicRef
  tryFirst?: boolean
  /** Shown under each part (its "new to me" button, when reopened above a question). */
  afterPart?: (index: number) => ReactNode
  /** Around each part's text (its help, when reopened above a question). */
  wrapPart?: (index: number, part: ReactNode) => ReactNode
}) {

  return (
    <div className="space-y-6">
      <LessonIntro lesson={lesson} tryFirst={tryFirst} />
      {lesson.parts?.length ? (
        lesson.parts.map((part, i) => (
          <section key={i} className="space-y-4">
            <h3 className="text-lg font-semibold">
              {i + 1}. {part.skill}
            </h3>
            {wrapPart ? wrapPart(i, <PartView part={part} />) : <PartView part={part} />}
            {afterPart?.(i)}

          </section>
        ))
      ) : (
        <>
          {lesson.explanation_md && <Markdown>{lesson.explanation_md}</Markdown>}
          {lesson.worked_example && <WorkedExampleView example={lesson.worked_example} />}
          {lesson.faded_example && <FadedExampleView faded={lesson.faded_example} topic={topic} />}
        </>
      )}
      <WrapUp lesson={lesson} />
    </div>
  )
}

function FadedExampleView({ faded, topic }: { faded: NonNullable<Lesson['faded_example']>; topic: TopicRef }) {
  // Kept until checked (drafts.ts): the same exercise wherever its lesson is open.
  const [attempt, setAttempt, clearAttempt] = useDraft(`lesson:${topic.id}:faded:${textKey(faded.problem)}`, () => '')
  const [shown, setShown] = useState(false)
  return (
    <section className="rounded-xl border border-border p-5">
      <h3 className="font-semibold">Your turn: complete the blanks</h3>
      <div className="mt-2">
        <Markdown>{faded.problem}</Markdown>
      </div>
      <div className="mt-3">
        <Markdown>{faded.partial_solution}</Markdown>
      </div>
      <MathTextarea
        value={attempt}
        onChange={setAttempt}
        topic={topic}
        rows={4}
        placeholder="Fill in the ____ parts here…"
        className="mt-3 w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm outline-none focus:border-accent"
      />
      {shown ? (
        <div className="mt-3 rounded-lg bg-good-soft p-3">
          <p className="mb-1 text-sm font-medium text-good">Solution: compare with yours</p>
          <Markdown>{faded.solution}</Markdown>
        </div>
      ) : (
        <Button
          size="sm"
          className="mt-2"
          onClick={() => {
            setShown(true)
            clearAttempt()
          }}
          disabled={!attempt.trim()}
        >
          Check against the solution
        </Button>
      )}
    </section>
  )
}

export function ExplainStep({ data, sessionId, onContinue }: { data: ExplainData; sessionId: number; onContinue: () => void }) {
  // Kept if you click away before submitting (drafts.ts).
  const [text, setText, clearText] = useDraft(`${stepScope(sessionId, data.progress)}explain:${data.topic.id}`, () => '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ score: number; feedback: { feedback: string; missing: string[]; misconceptions: string[] } } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await api.post(`/sessions/${sessionId}/answer`, { response: { text } }))
      clearText()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Badge tone="good">Explain it back</Badge>
        <span className="text-sm text-muted">{data.topic.name}</span>
      </div>
      <Markdown>{data.prompt}</Markdown>
      <p className="text-sm text-muted">
        Writing it in your own words is one of the best ways to find gaps. Your explanation is saved to this topic's
        note in Obsidian.
      </p>
      <MathTextarea
        value={text}
        onChange={setText}
        disabled={!!result || busy}
        topic={data.topic}
        rows={10}
        className="w-full rounded-lg border border-border bg-surface p-3 text-sm leading-relaxed outline-none focus:border-accent"
      />
      <p className="text-right text-xs text-muted">{words} words</p>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!result ? (
        <Button variant="primary" onClick={submit} loading={busy} disabled={words < 20}>
          Submit explanation
        </Button>
      ) : (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="font-medium">
            <CheckCircle2 className="mr-1 inline h-4 w-4 text-good" /> Score: {Math.round(result.score * 100)}%
          </p>
          <Markdown>{result.feedback.feedback}</Markdown>
          {!!result.feedback.missing?.length && (
            <p className="text-sm text-muted">Missing: {result.feedback.missing.join('; ')}</p>
          )}
          <Button variant="primary" onClick={onContinue} autoFocus>
            Continue
          </Button>
        </div>
      )}
    </div>
  )
}

function RecapTile({ icon: Icon, label, value, suffix = '', delay }: { icon: ComponentType<{ className?: string }>; label: string; value: number; suffix?: string; delay: number }) {
  const shown = useCountUp(value, 800, delay)
  return (
    <div className="animate-pop surface rounded-xl border border-border p-4 shadow-card" style={{ animationDelay: `${delay}ms` }}>
      <Icon className="mx-auto h-4 w-4 text-muted" />
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
        {Math.round(shown)}
        {suffix}
      </p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  )
}

/** What the session achieved, in words: levels learned and confirmed, not % right (above 90%
 * usually means it was too easy; questions you get wrong are part of learning). */
function recapHeadline(learned: number, confirmed: number, summary: SessionSummary) {
  const parts = [
    learned && `${plural(learned, 'level')} learned`,
    confirmed && `${confirmed} confirmed by review`,
  ].filter(Boolean)
  if (parts.length) return parts.join(', ')
  // Nothing moved up a level: say what the time went on, rather than a bare "done".
  if (summary.questions) return `You practised ${plural(summary.questions, 'question')}`
  if (summary.topics.length) return `You studied ${plural(summary.topics.length, 'topic')}`
  return 'Session done'
}

/** When the next reviews fall due (the Mac's Today counts them); null when it isn't known. */
export function dueNextText(t: Pick<Today, 'due_reviews' | 'due_tomorrow'> | undefined): string | null {
  if (!t) return null
  if (t.due_reviews > 0) return `Due next: ${plural(t.due_reviews, 'review')} waiting now.`
  if (t.due_tomorrow > 0) return `Due next: ${plural(t.due_tomorrow, 'review')} tomorrow.`
  return 'Due next: nothing tomorrow. Your next reviews are a few days off.'
}

export function CompleteView({ summary, kind, mastered = [] }: { summary: SessionSummary; kind?: string; mastered?: MasteredLevel[] }) {
  const drawable = useBrainDrawable()
  const accuracy = summary.questions ? Math.round((summary.correct / summary.questions) * 100) : 0
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  // The phone has no /today (it plans a whole Mac session): its own Today has the streak too.
  const today = useQuery({
    queryKey: [CLOUD ? 'pocket-today' : 'today'],
    queryFn: () => api.get<Pick<Today, 'streak'> & Partial<Pick<Today, 'due_reviews' | 'due_tomorrow' | 'open_session'>>>(CLOUD ? '/pocket/today' : '/today'),
  })
  useWriteAhead(today)
  // Said only once the vault has written (never on the phone, which doesn't write it).
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), enabled: !CLOUD })
  const dueNext = CLOUD || today.data?.due_reviews === undefined ? null : dueNextText(today.data as Pick<Today, 'due_reviews' | 'due_tomorrow'>)
  const names = new Map(graph.data?.topics.map((t) => [t.id, t.name]))
  const diagnostic = kind === 'diagnostic' || summary.known !== undefined
  // Kept with the session (so they survive leaving and coming back); older sessions fall back
  // to what this page saw.
  const learned: MasteredLevel[] = summary.learned
    ? summary.learned.map((l) => ({ topic: names.get(l.topic_id) ?? l.topic_id, topicId: l.topic_id, level: l.level }))
    : mastered
  const confirmed = summary.confirmed ?? []
  // The end of a session is the brain's moment: what you learned ignites in it, above the recap (on
  // the Mac, where the brain is drawn; elsewhere a mark of done stands in).
  const [noBrain, setNoBrain] = useState(false) // it couldn't be drawn after all: the done mark stands in
  const brainFailed = useCallback(() => setNoBrain(true), [])
  const brain = !CLOUD && drawable && !noBrain
  const ignite = [...new Set(learned.length ? learned.map((l) => l.topicId) : summary.topics)]
  // How it went takes the keyboard: it's read out, and Tab starts from it.
  const headline = useRef<HTMLHeadingElement>(null)
  useEffect(() => headline.current?.focus({ preventScroll: true }), [])

  return (
    <div className="space-y-8 text-center">
      <div className="flex flex-col items-center">
        {brain ? (
          <IgniteBrain ids={ignite} onFail={brainFailed} />
        ) : (
          <div className="animate-pop-big grid h-20 w-20 place-items-center rounded-full bg-good-soft text-good">
            {learned.length ? <Sparkles className="h-9 w-9" /> : <CheckCircle2 className="h-9 w-9" />}
          </div>
        )}
        <h2 ref={headline} tabIndex={-1} className="mt-4 animate-rise font-display text-2xl font-medium outline-none [animation-delay:150ms]">
          {diagnostic ? 'Diagnostic complete' : recapHeadline(learned.length, confirmed.length, summary)}
        </h2>
        {today.data && today.data.streak > 0 && (
          <p className="mt-2 inline-flex animate-rise items-center gap-1.5 text-sm font-medium text-warn [animation-delay:250ms]">
            <StreakFlame lit /> {today.data.streak}-day streak
          </p>
        )}
      </div>

      <div className={clsx('mx-auto grid max-w-md gap-3', summary.questions ? 'grid-cols-3' : 'max-w-xs grid-cols-2')}>
        <RecapTile icon={Target} label={summary.questions === 1 ? 'question' : 'questions'} value={summary.questions} delay={200} />
        {/* A percentage of no questions says nothing. */}
        {summary.questions > 0 && (
          <RecapTile icon={CheckCircle2} label="right (80–85% is the sweet spot)" value={accuracy} suffix="%" delay={300} />
        )}
        <RecapTile icon={Clock} label={summary.minutes === 1 ? 'minute' : 'minutes'} value={summary.minutes} delay={400} />
      </div>
      {dueNext && <p className="text-sm">{dueNext}</p>}

      {summary.mock && <MockDebrief debrief={summary.mock} />}

      {learned.length > 0 && (
        <section>
          <h3 className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold">
            <Trophy className="h-4 w-4 text-good" /> Levels learned
          </h3>
          <div className="flex flex-wrap justify-center gap-2">
            {learned.map((m, i) => (
              <span key={`${m.topicId}:${m.level}`} className="animate-pop-big" style={{ animationDelay: `${500 + i * 120}ms` }}>
                <Link
                  to={`/topic/${m.topicId}`}
                  className="inline-flex items-center gap-1.5 border border-heat-4/50 bg-bg/80 px-3 py-1 text-sm font-medium text-heat-5 transition-colors hover:border-heat-5"
                >
                  <Sparkles className="h-3.5 w-3.5" /> {m.topic} · L{m.level} {LEVEL_NAMES[m.level]}
                </Link>
              </span>
            ))}
          </div>
        </section>
      )}

      {confirmed.length > 0 && (
        <section>
          <h3 className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold">
            <CheckCircle2 className="h-4 w-4 text-good" /> Confirmed by a spaced review
          </h3>
          <div className="flex flex-wrap justify-center gap-2">
            {confirmed.map((c) => (
              <Link
                key={`${c.topic_id}:${c.level}`}
                to={`/topic/${c.topic_id}`}
                className="border border-good/30 bg-bg/80 px-3 py-1 text-sm text-good"
              >
                {names.get(c.topic_id) ?? c.topic_id} · L{c.level}
              </Link>
            ))}
          </div>
        </section>
      )}

      {summary.topics.length > 0 && !diagnostic && (
        <section>
          <h3 className="mb-3 text-sm font-semibold text-muted">Topics you worked on</h3>
          <div className="stagger flex flex-wrap justify-center gap-2">
            {summary.topics.map((id, i) => (
              <Link
                key={id}
                to={`/topic/${id}`}
                style={{ '--i': i + 6 } as React.CSSProperties}
                className="border border-border bg-bg/80 px-3 py-1 text-sm transition-colors hover:border-accent hover:text-accent"
              >
                {names.get(id) ?? id}
              </Link>
            ))}
          </div>
        </section>
      )}

      {summary.known !== undefined && (
        <div className="mx-auto max-w-lg text-left text-sm">
          <p>
            <strong>{summary.known.length}</strong> topics already known,{' '}
            <strong>{summary.unknown?.length ?? 0}</strong> to learn
            {summary.uncertain?.length ? `, ${summary.uncertain.length} still uncertain (they'll be checked as you go)` : ''}.
          </p>
          <p className="mt-2 text-muted">
            Knowledge the diagnostic inferred is provisional: your first reviews confirm it or send you back to fill the
            gap.
          </p>
        </div>
      )}
      {/* The phone never writes the vault (the Mac does, the next time it runs). */}
      {!CLOUD && status.data && !status.data.vault_error && (
        <p className="text-sm text-muted">Your Obsidian vault has been updated with today's progress.</p>
      )}
      {/* Until you've read it once: the guide to using the tutor well (a few minutes). */}
      {!CLOUD && !guideSeen() && (
        <p className="text-sm">
          New here?{' '}
          <Link to="/guide" className="text-accent underline">
            How to use it well
          </Link>{' '}
          <span className="text-muted">is a three-minute read on getting the most from each session, and why it works.</span>
        </p>
      )}
      {/* Studying more is never blocked: another quarter hour of what comes next (on the Mac; the
          phone has its own Another-few-minutes on its Today). */}
      {!CLOUD && !diagnostic && !summary.mock ? (
        <>
          {summary.custom && <CustomRecapView r={summary.custom} />}
          <KeepGoing repo={summary.repo} custom={summary.custom} />
        </>
      ) : (
        <div className="flex justify-center gap-3">
          <BackToToday />
          {CLOUD ? <LinkButton to="/topics">See your topics</LinkButton> : <LinkButton to="/map">See your map</LinkButton>}
        </div>
      )}
    </div>
  )
}

/** The end of a custom session: how much of what it set out to learn was learned, and what's next
 * on the picks' path. */
function CustomRecapView({ r }: { r: CustomRecap }) {
  return (
    <section className="mx-auto max-w-lg border border-border px-4 py-3 text-left text-sm">
      {r.built && <BuiltLessonDone built={r.built} />}
      {(!r.built || r.goal_total > 0) && (
        <p className="font-medium">
          {r.title}: {r.goal_done} of {plural(r.goal_total, 'level')} it set out to learn
        </p>
      )}
      <p className="mt-1 text-muted">
        {r.path_left
          ? `${plural(r.path_left, 'level')} left on the path (about ${duration(r.minutes_left)})${r.next ? `; next: ${r.next.name} L${r.next.level}` : ''}.`
          : 'Everything there is learned to the deepest level.'}
      </p>
      {r.dropped.length > 0 && (
        <p className="mt-1 text-muted">
          Set aside for now: {r.dropped.map((d) => `${d.name} L${d.level}`).join(', ')}. A level that kept going wrong rests, then comes back
          taught another way.
        </p>
      )}
    </section>
  )
}

/** A lesson you built, at the end of its session: back to the code that showed you needed it. */
function BuiltLessonDone({ built }: { built: NonNullable<CustomRecap['built']> }) {
  if (!built.studied)
    return <p className="mb-2">You haven't finished “{built.title}” yet. It's waiting on your <Link to="/plan/research" className="text-accent underline">Plan</Link>.</p>
  const further = <p className="mt-1">Want to take it further? Use Build on this, under Studied on your <Link to="/plan/research" className="text-accent underline">Plan</Link>.</p>
  if (!built.back_to.length) return <div className="mb-2"><p className="font-medium">You've studied “{built.title}”.</p>{further}</div>
  return (
    <div className="mb-2">
      <p className="font-medium">You've studied “{built.title}”. Now use it where the gap showed:</p>
      <ul className="mt-1 list-disc pl-5">
        {built.back_to.map((b) => (
          <li key={b.kind + b.title}>
            {b.kind === 'milestone' ? (
              <>Fix it in <Link to="/practice/projects" className="text-accent underline">{b.title}</Link>, then ask for another review.</>
            ) : (
              <>Solve <Link to="/practice/leetcode" className="text-accent underline">{b.title}</Link> again from scratch.</>
            )}
          </li>
        ))}
      </ul>
      {further}
    </div>
  )
}

/** The way out, and what Enter does at the end of a session: going on is a choice (K, or its button), never what a
 * press too many starts. One straight after the last question's isn't taken for it: you'd miss how it went. */
function BackToToday() {
  const navigate = useNavigate()
  const settled = useAfter(800)
  usePageKeys((e) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || acting(e.target)) return
    e.preventDefault()
    navigate('/')
  }, settled)
  return (
    <LinkButton variant="primary" to="/">
      Back to Today <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
    </LinkButton>
  )
}

/** "Keep going": a new session of what comes next (POST /sessions/daily with `more`), never empty.
 * After a codebase session it carries on with that codebase (its next batch, or more of its
 * interview prep), with the daily plan a click away. K takes the first of what's offered. */
function KeepGoing({ repo, custom }: { repo?: SessionSummary['repo']; custom?: CustomRecap }) {
  const navigate = useNavigate()
  const again = useStartCustom()
  const go = (r: { session_id: number }) => navigate(`/session/${r.session_id}`)
  const more = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/daily', { minutes: 15, more: true }),
    onSuccess: go,
    meta: { inline: true },
  })
  const same = useMutation({
    mutationFn: () => api.post<{ session_id: number }>(`/codebases/${repo!.slug}/${repo!.prep ? 'prep/' : ''}session`, {}),
    onSuccess: go,
    meta: { inline: true },
  })
  // How long the next one takes: a level is finished once started, so it's often longer than a quarter hour.
  const plan = useQuery({ queryKey: ['prepare', 'more'], queryFn: () => api.get<PrepStatus>('/prepare/status?minutes=15&more=true') })
  const takes = plan.data?.minutes ? ` · ${about(plan.data.minutes)}` : ''
  const failed = same.error ?? more.error ?? again.error
  const starting = [same, more, again].some((m) => m.isPending || m.isSuccess)
  // The same picks, carrying on along their path: a new goal from where you are now.
  const onPath = custom && custom.path_left > 0 ? custom : null
  const further = (minutes: number) => onPath && again.mutate({ ...onPath.picks, minutes, style: onPath.style })
  const furtherFor = again.isPending ? again.variables.minutes : null
  const next = repo ? same : more
  const carryOn = () => (onPath ? further(15) : next.mutate())
  usePageKeys((e) => {
    if (e.key.toLowerCase() !== 'k' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || starting) return
    e.preventDefault()
    carryOn()
  })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap justify-center gap-3">
        <BackToToday />
        <Button loading={onPath ? furtherFor === 15 : next.isPending} onClick={carryOn}>
          {onPath ? 'Another 15 min on this' : repo ? `Keep going on ${repo.name}` : `Keep going${takes}`} <kbd>K</kbd>
        </Button>
        {onPath && (
          <Button loading={furtherFor === 30} onClick={() => further(30)}>
            Another 30 min on this
          </Button>
        )}
      </div>
      <div className="flex flex-wrap justify-center gap-1">
        {(onPath || repo) && (
          <Button size="sm" variant="ghost" loading={more.isPending} onClick={() => more.mutate()}>
            Something else{takes}
          </Button>
        )}
        <LinkButton size="sm" variant="ghost" to="/study">Something specific…</LinkButton>
        <LinkButton size="sm" variant="ghost" to="/map">See your map</LinkButton>
      </div>
      {onPath && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-muted">
          Or any length on this:
          <CustomLength
            title={onPath.title}
            minutes={onPath.minutes}
            loading={furtherFor !== null && ![15, 30].includes(furtherFor)}
            onStart={further}
          />
        </div>
      )}
      {failed && <ErrorBox error={failed} onRetry={again.error ? undefined : () => (same.error ? same : more).mutate()} />}
    </div>
  )
}
