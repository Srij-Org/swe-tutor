// On the phone a lesson part has no "Some of this was new to me" (as questions there don't):
// catch-ups are built on the Mac.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Lesson, Step } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { TOPIC } from '../../test/fixtures'
import { LessonStep } from './LessonStep'

vi.mock('../../mode', () => ({ CLOUD: true }))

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

describe('a lesson part on the phone', () => {
  it('has no "new to me" button, and N does nothing', () => {
    fakeServer()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <LessonStep data={data} sessionId={1} onContinue={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('button', { name: /Some of this was new to me/ })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.queryByText('Which parts are new to you?')).toBeNull()
  })
})
