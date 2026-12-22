// "Add to the lesson": keeping a tutor reply (drafted, edited, saved under a part), and the kept
// answers as dropdowns under the lesson's parts, against a faked server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Clarification, Lesson, Step } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { TOPIC } from '../../test/fixtures'
import { TutorPanel, useTutor } from '../Tutor'
import type { KeepTarget } from './Clarifications'
import { LessonStep } from './LessonStep'

const reply = (text: string, id: number) =>
  new Response(`data: ${JSON.stringify({ text })}\n\ndata: ${JSON.stringify({ done: true, message_id: id })}\n\n`, { status: 200 })

const wrap = (node: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )

const keep: KeepTarget = { topicId: TOPIC.id, level: 1, lessonId: 42, partIndex: 1, parts: ['Appending', 'Truncating'] }

function Chat({ target }: { target?: KeepTarget }) {
  const tutor = useTutor(`topic:${TOPIC.id}`)
  return (
    <>
      <button onClick={() => tutor.send('Why does > empty the file?', { lessonId: 42, part: 1 })}>ask</button>
      <TutorPanel tutor={tutor} keep={target} />
    </>
  )
}

describe('keeping a tutor reply in the lesson', () => {
  it('drafts it, lets you edit it, and saves it under the part you were reading', async () => {
    const server = fakeServer([
      [/\/tutor\/chat/, () => reply('It truncates before writing.', 7)],
      [/\/clarifications\/draft/, () => ({ question: 'Why does > empty the file?', answer: 'It truncates first.' })],
      [/\/clarifications$/, (body) => ({ id: 1, topic_id: TOPIC.id, level: 1, created_at: '', ...body })],
    ])
    wrap(<Chat target={keep} />)
    fireEvent.click(screen.getByText('ask'))
    fireEvent.click(await screen.findByRole('button', { name: /Add to the lesson/ }))
    expect(server.sent(/\/tutor\/chat/)[0]).toMatchObject({ lesson_id: 42, part: 1 })
    expect(server.sent(/\/clarifications\/draft/)).toEqual([{ message_id: 7, lesson_id: 42, part: 1 }])
    const answer = await screen.findByLabelText('Answer')
    fireEvent.change(answer, { target: { value: 'It truncates the file to empty, then writes.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save to the lesson' }))
    expect(await screen.findByText(/Added under ‘Truncating’/)).toBeTruthy()
    expect(server.sent(/\/clarifications$/)).toEqual([
      { topic_id: TOPIC.id, level: 1, part: 'Truncating', question: 'Why does > empty the file?', answer: 'It truncates the file to empty, then writes.' },
    ])
  })

  it('offers no keeping away from a lesson', async () => {
    fakeServer([[/\/tutor\/chat/, () => reply('Think about it.', 8)]])
    wrap(<Chat />)
    fireEvent.click(screen.getByText('ask'))
    await screen.findByText('Think about it.')
    expect(screen.queryByRole('button', { name: /Add to the lesson/ })).toBeNull()
  })

  it('gives a finished reply its stored id', async () => {
    fakeServer([[/\/tutor\/chat/, () => reply('Yes.', 9)]])
    const { result } = renderHook(() => useTutor('topic:x'))
    act(() => void result.current.send('Q?'))
    await waitFor(() => expect(result.current.messages.at(-1)).toEqual({ role: 'assistant', content: 'Yes.', id: 9 }))
  })
})

const lesson: Lesson = {
  title: 'Redirection',
  hook: '',
  parts: [
    { skill: 'Appending', explanation_md: 'Adds to the end.', worked_example: { problem: 'p', steps: [], final_answer: 'a' } },
    { skill: 'Truncating', explanation_md: 'Empties first.', worked_example: { problem: 'p', steps: [], final_answer: 'a' } },
  ],
  key_takeaways: [],
  common_mistakes: [],
}

const kept = (id: number, part: string, question: string): Clarification =>
  ({ id, topic_id: TOPIC.id, level: 1, part, question, answer: `Answer ${id}`, created_at: '' })

function showPart(part: number) {
  const data: Extract<Step, { type: 'lesson' }> = {
    type: 'lesson', step: { type: 'lesson', topic_id: TOPIC.id, level: 1, part }, topic: TOPIC, lesson, lesson_id: 42,
    style: 'worked', progress: { done: 0, total: 4, minutes_left: 8 },
  }
  wrap(<LessonStep data={data} sessionId={1} onContinue={vi.fn()} />)
}

describe('kept answers in the lesson', () => {
  it('sit under their part; ones from an older version of the lesson come at its end', async () => {
    fakeServer([[/\/clarifications\?level=1/, () => [kept(1, 'Appending', 'Q on appending?'), kept(2, 'Gone part', 'Q from before?'),
      kept(3, 'Truncating', 'Q on truncating?')]]])
    showPart(0)
    expect(await screen.findByText('Q on appending?')).toBeTruthy()
    expect(screen.queryByText('Q on truncating?')).toBeNull()
    expect(screen.queryByText('Q from before?')).toBeNull() // not the last part
  })

  it('shows leftovers on the last part, and Edit and Delete change it', async () => {
    const server = fakeServer([
      [/\/clarifications\?level=1/, () => [kept(3, 'Truncating', 'Q on truncating?'), kept(2, 'Gone part', 'Q from before?')]],
      [/\/clarifications\/\d+$/, (body) => ({ ...kept(3, 'Truncating', 'Q on truncating?'), ...body })],
    ])
    showPart(1)
    expect(await screen.findByText('Q from before?')).toBeTruthy()
    expect(screen.getByText('From earlier versions of this lesson')).toBeTruthy()
    fireEvent.click(screen.getByText('Q on truncating?'))
    fireEvent.click(screen.getAllByRole('button', { name: /Edit/ })[0])
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Better answer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(server.sent(/\/clarifications\/3$/)).toEqual([{ question: 'Q on truncating?', answer: 'Better answer' }]))
    fireEvent.click(screen.getAllByRole('button', { name: /Delete/ })[1])
    expect(server.sent(/\/clarifications\/2$/)).toHaveLength(0) // there's no getting it back: a second press
    fireEvent.click(screen.getByRole('button', { name: 'Press again to delete it' }))
    await waitFor(() => expect(server.sent(/\/clarifications\/2$/)).toEqual([{ archived: true }]))
  })

  it('stays open once it is saved, and Cancel forgets what you typed', async () => {
    let answer = 'Answer 3'
    fakeServer([
      [/\/clarifications\?level=1/, () => [{ ...kept(3, 'Truncating', 'Q on truncating?'), answer }]],
      [/\/clarifications\/3$/, (body) => ((answer = (body as { answer: string }).answer), { ...kept(3, 'Truncating', 'Q on truncating?'), answer })],
    ])
    showPart(1)
    const entry = (await screen.findByText('Q on truncating?')).closest('details')!
    fireEvent.click(screen.getByText('Q on truncating?'))
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Thrown away' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    expect((screen.getByLabelText('Answer') as HTMLTextAreaElement).value).toBe('Answer 3')
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Better answer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Better answer')).toBeTruthy()
    expect(entry.open).toBe(true) // you see what you saved
  })
})
