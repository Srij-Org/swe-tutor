// "Some of this was new to me" on a lesson part, as you use it: open it (click or N), tick an
// idea, build the catch-up, see its plan and start it, against a faked server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CatchupPlan, Lesson, Step } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { TOPIC } from '../../test/fixtures'
import { LessonStep } from './LessonStep'

const lesson: Lesson = {
  title: 'Redirection',
  hook: 'Logs pile up.',
  parts: [
    {
      skill: 'Appending with >>',
      explanation_md: 'A file descriptor is where output goes.',
      worked_example: { problem: 'Append hi', steps: [], final_answer: 'echo hi >> log.txt' },
    },
    {
      skill: 'Truncating with >',
      explanation_md: 'It empties the file first.',
      worked_example: { problem: 'Replace', steps: [], final_answer: 'echo hi > log.txt' },
    },
  ],
  key_takeaways: [],
  common_mistakes: [],
}

const data: Extract<Step, { type: 'lesson' }> = {
  type: 'lesson',
  step: { type: 'lesson', topic_id: TOPIC.id, level: 1, part: 1 },
  topic: TOPIC,
  lesson,
  lesson_id: 42,
  style: 'worked',
  progress: { done: 1, total: 6, minutes_left: 10 },
}

const plan: CatchupPlan = {
  catchup_id: 3,
  gist: 'Truncating with >',
  from: 'lesson',
  minutes: 11,
  saved_for_later: false,
  steps: [
    { kind: 'topic', topic_id: 'os-files', topic: 'File descriptors', track: 'Operating systems', level: 1, practice: 2 },
    { kind: 'revisit', topic_id: TOPIC.id, topic: TOPIC.name, track: TOPIC.track, level: 1, practice: 0 },
  ],
}

let server: ReturnType<typeof fakeServer>

beforeEach(() => {
  server = fakeServer([
    [/\/lesson-breakdown\/42/, () => ({ concepts: [{ name: 'File descriptors', what: 'Where output goes', phrase: '' }] })],
    [/\/sessions\/1\/catchup/, () => plan],
  ])
})

function show() {
  const onContinue = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LessonStep data={data} sessionId={1} onContinue={onContinue} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return onContinue
}

describe('a lesson part that was new to you', () => {
  it('asks which ideas, builds a catch-up for this part, then Enter starts it', async () => {
    const onContinue = show()
    fireEvent.click(screen.getByRole('button', { name: /Some of this was new to me/ }))
    fireEvent.click(await screen.findByRole('button', { name: /File descriptors/ }))
    fireEvent.click(screen.getByRole('button', { name: /Build my catch-up \(1\)/ }))
    expect(await screen.findByText(/Your catch-up/)).toBeTruthy()
    expect(server.sent(/\/catchup/)).toEqual([{ lesson_id: 42, part: 1, unknown: ['File descriptors'], extra: '' }])
    expect(server.requests.some((r) => r.url.endsWith('/lesson-breakdown/42?part=1'))).toBe(true)
    expect(screen.getByText('So you can follow “Truncating with >”.')).toBeTruthy()
    expect(screen.getByText('Back to this part, to read it again')).toBeTruthy()
    await act(async () => {}) // the plan's key handler is attached once its effects have run
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(onContinue).toHaveBeenCalledTimes(1) // the plan's Enter, not the lesson's as well
  })

  it('opens with N, and Enter there builds rather than moving on', async () => {
    const onContinue = show()
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(await screen.findByText('Which parts are new to you?')).toBeTruthy()
    await act(async () => {})
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(onContinue).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Never mind' }))
    expect(screen.getByRole('button', { name: /Some of this was new to me/ })).toBeTruthy()
  })
})
