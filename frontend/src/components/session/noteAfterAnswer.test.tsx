// The note box under an answer's feedback: after a miss, prompted by what you missed; after a right
// answer, simply offered. Never in a diagnostic.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { fakeServer } from '../../test/fakeServer'
import { result, TOPIC } from '../../test/fixtures'
import { FeedbackView } from './ItemStep'

function show(score: number, diagnostic = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <FeedbackView result={{ ...result(score), attempt_id: 41 }} kind="short" level={2} topic={TOPIC}
          onContinue={() => {}} diagnostic={diagnostic} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('a note after an answer', () => {
  it('can be written after a right answer, and is kept with that answer', async () => {
    const note = { id: 3, topic_id: TOPIC.id, level: 2, text: '- rules, not only format', part: '', attempt_id: 41, item_id: 7,
      question: '', check: { ok: true, comment: '' }, archived: false, created_at: '2026-12-18T20:00:00Z', updated_at: '2026-12-18T20:00:00Z' }
    const server = fakeServer([[/\/notes$/, () => note], [/\/notes\/3$/, () => note]])
    show(1)
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    expect(screen.queryByText('In your words, what you missed:')).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: note.text } })
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(await screen.findByText('Saved to your notes for this topic')).toBeTruthy()
    expect(server.sent(/\/notes$/)).toEqual([{ topic_id: TOPIC.id, level: 2, text: note.text, attempt_id: 41, part: '' }])
  })

  it('is prompted by the mistake after a miss', () => {
    fakeServer()
    show(0)
    expect(screen.getByRole('button', { name: 'Note it in your own words' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull()
  })

  it('is not offered in a diagnostic', () => {
    fakeServer()
    show(1, true)
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull()
  })
})
