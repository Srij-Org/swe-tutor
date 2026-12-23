// An earlier step of the session, gone back to: a question as you answered it, with its feedback
// and the note box it offered, or a lesson part. Nothing here is answered or graded again.
import { ArrowLeft, ArrowRight, History } from 'lucide-react'
import clsx from 'clsx'
import type { AnswerResult, PastStep } from '../../api'
import { CLOUD } from '../../mode'
import { Markdown } from '../Markdown'
import { NoteComposer } from '../notes/Notes'
import { Badge, Button, LEVEL_NAMES } from '../ui'
import { answeredDraft, ItemInput } from './ItemInputs'
import { FeedbackView } from './ItemStep'
import { CONTEXT_LABEL } from './labels'
import { LessonBody, PartView } from './LessonStep'

/** Above the step you went back to: where you are, earlier and later, and the way back. */
export function LookingBackBar({
  index,
  count,
  backLabel,
  onEarlier,
  onLater,
  onCurrent,
}: {
  index: number
  count: number
  backLabel: string
  onEarlier: () => void
  onLater: () => void
  onCurrent: () => void
}) {
  return (
    <div
      className={clsx(
        'glass-dense z-10 mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-accent/30 px-3 py-2 text-sm shadow-card',
        !CLOUD && 'sticky top-2',
      )}
    >
      <History className="h-4 w-4 text-accent" />
      <span className="font-medium">Looking back</span>
      <span className="text-muted tabular-nums">
        step {index + 1} of {count}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="sm" onClick={onEarlier} disabled={index === 0} tip="Earlier (←)">
          <ArrowLeft className="h-4 w-4" /> Earlier
        </Button>
        <Button variant="ghost" size="sm" onClick={onLater} tip="Later (→)">
          Later <ArrowRight className="h-4 w-4" />
        </Button>
        <Button variant="primary" size="sm" onClick={onCurrent} tip={`${backLabel} (Esc)`}>
          {backLabel}
        </Button>
      </span>
    </div>
  )
}

export function PastStepView({ data, backLabel, onCurrent }: { data: PastStep; backLabel: string; onCurrent: () => void }) {
  if (data.type === 'lesson') {
    const parts = data.lesson.parts ?? []
    const index = data.step.part ?? 0
    const part = parts[index]
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">Lesson</Badge>
          <Badge>
            L{data.step.level} · {LEVEL_NAMES[data.step.level]}
          </Badge>
          <span className="text-sm text-muted">
            {part ? `Part ${index + 1} of ${parts.length} · ${part.skill}` : data.topic.name}
          </span>
        </div>
        {part ? (
          <>
            <h2 className="text-xl font-semibold">{part.skill}</h2>
            <PartView part={part} />
            <NoteComposer topic={data.topic} level={data.step.level} part={part.skill} title="Add to my notes" />
          </>
        ) : data.lesson.title ? (
          <LessonBody lesson={data.lesson} topic={data.topic} />
        ) : (
          <p className="text-sm text-muted">This lesson isn't saved any more.</p>
        )}
        <div className="border-t border-border pt-4">
          <Button variant="primary" onClick={onCurrent} autoFocus>
            {backLabel} <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
          </Button>
        </div>
      </div>
    )
  }

  const { item, result } = data
  const draft = answeredDraft(item, data.response)
  const full: AnswerResult = { ...result, mastery: null, newly_mastered: false, knocked_out: [] }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={data.context === 'review' ? 'muted' : data.context === 'diagnostic' ? 'warn' : 'accent'}>
          {CONTEXT_LABEL[data.context] ?? data.context}
        </Badge>
        <Badge>
          L{item.level} · {LEVEL_NAMES[item.level]}
        </Badge>
        <span className="text-sm text-muted">{data.topic.name}</span>
      </div>
      <Markdown>{item.prompt}</Markdown>
      <ItemInput
        item={item}
        draft={draft}
        setDraft={() => {}}
        disabled
        correctChoice={result.feedback.correct_choice}
        correctReason={result.feedback.correct_reason}
      correctCases={result.feedback.correct_cases}
      caseWhy={result.feedback.case_why}
        topic={data.topic}
        pickingReason={false}
        onPickAnswer={() => {}}
      />
      <FeedbackView
        result={full}
        response={data.response}
        kind={item.kind}
        language={item.language}
        level={item.level}
        topic={data.topic}
        onContinue={onCurrent}
        diagnostic={data.context === 'diagnostic'}
        past
        continueLabel={backLabel}
      />
    </div>
  )
}
