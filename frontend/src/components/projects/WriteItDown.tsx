// What to write while building a milestone, and where: a build log (LOG.md) in the repo beside
// the code, plus a README and commit messages. The review reads all three (llm/projects.py).
import { Check, ChevronDown, Copy, NotebookPen } from 'lucide-react'
import { useState } from 'react'
import { useKept } from '../../kept'
import { localDay } from '../../text'
import { Button } from '../ui'

export const logEntry = (title: string, date = localDay()) =>
  `## ${date} · ${title}

Plan:
-

Decision: (options → what I chose → why → what would change my mind)

Problem: (exact error → what I tried → cause → fix)

Learned:
-
`

export const README_OUTLINE = `# Project name

One or two sentences: what it does and who it's for.

## Run it

## Test it

## How it's laid out

## Known limits
`

const PHASES: [string, string[]][] = [
  ['Before you start', ['The goal in your own words.', 'A plan in 3–5 steps.', "What you don't know yet."]],
  [
    'While you build, write when…',
    [
      "You're stuck for 10+ minutes: the exact error, what you tried, the cause, the fix. The cause is the line you'll learn from.",
      'You choose between two ways: the options, what you chose and why, and what would make you change it.',
      'Something surprises you: "I expected X, got Y, because Z."',
    ],
  ],
  ['When it works', ["What works now.", "What you'd do differently.", 'Answers to the design questions.']],
]

function CopyButton({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      size="sm"
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }
    >
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : label}
    </Button>
  )
}

export function WriteItDown({ title, first, asked }: { title: string; first: boolean; asked: string[] }) {
  const [open, setOpen] = useKept(`write ${title}`, false)
  return (
    <div className="rounded-lg border border-border">
      <button className="flex w-full items-center gap-2 p-3 text-left text-sm font-medium" onClick={() => setOpen(!open)} aria-expanded={open}>
        <NotebookPen className="h-4 w-4 text-muted" /> Write it down
        <span className="font-normal text-muted">· in LOG.md, beside your code</span>
        <ChevronDown className={`ml-auto h-4 w-4 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-border p-3 text-sm">
          {PHASES.map(([heading, points]) => (
            <div key={heading}>
              <p className="font-medium">{heading}</p>
              <ul className="list-disc pl-5 text-muted">
                {points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </div>
          ))}
          {asked.length > 0 && (
            <div>
              <p className="font-medium">Answer these in LOG.md (from the last review)</p>
              <ul className="list-disc pl-5 text-muted">
                {asked.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-muted">
            Commits: one change each, the subject in the imperative and under 50 characters ("Add search command"), the why in the
            body.
          </p>
          <div className="flex flex-wrap gap-2">
            <CopyButton label="Copy log entry" text={logEntry(title)} />
            {first && <CopyButton label="Copy README outline" text={README_OUTLINE} />}
          </div>
        </div>
      )}
    </div>
  )
}
