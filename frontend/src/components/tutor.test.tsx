// The tutor's conversation: one reply at a time, which belongs to the step it was asked on, and what
// you typed is yours until it's been taken.
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TutorPanel, useTutor } from './Tutor'

/** A reply the test feeds a piece at a time, as the server streams it. */
function streamed() {
  let feed!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (feed = c) })
  const say = (text: string) => feed.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ text })}\n\n`))
  return { response: new Response(body, { status: 200 }), say, end: () => feed.close() }
}

let replies: ReturnType<typeof streamed>[]
let chats: { signal?: AbortSignal | null }[]

beforeEach(() => {
  replies = []
  chats = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/tutor/chat')) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
      chats.push({ signal: init?.signal })
      const r = streamed()
      replies.push(r)
      // A stopped request ends its stream, as the browser does.
      init?.signal?.addEventListener('abort', () => {
        try {
          r.end()
        } catch {
          /* already ended */
        }
      })
      return r.response
    }),
  )
})

describe('asking the tutor', () => {
  it('takes one question at a time, and says whether it took yours', async () => {
    const { result } = renderHook(() => useTutor('item:1'))
    let first = false
    let second = true
    act(() => void (first = result.current.send('Give me a hint.')))
    act(() => void (second = result.current.send('Give me a hint.')))
    expect(first).toBe(true)
    expect(second).toBe(false) // still replying: not sent, so nothing to charge for
    await waitFor(() => expect(chats).toHaveLength(1))
  })

  it("keeps a reply out of the next step's conversation", async () => {
    const { result, rerender } = renderHook(({ thread }) => useTutor(thread), { initialProps: { thread: 'item:1' } })
    act(() => void result.current.send('Why is this O(n)?'))
    await waitFor(() => expect(replies).toHaveLength(1))
    await act(async () => replies[0].say('Because '))
    await waitFor(() => expect(result.current.messages.at(-1)?.content).toBe('Because '))
    rerender({ thread: 'item:2' })
    expect(chats[0].signal?.aborted).toBe(true)
    await waitFor(() => expect(result.current.busy).toBe(false)) // the new step can ask straight away
    expect(result.current.messages).toEqual([])
  })

  it('can be stopped, keeping what had arrived', async () => {
    const { result } = renderHook(() => useTutor('item:1'))
    act(() => void result.current.send('Explain recursion.'))
    await waitFor(() => expect(replies).toHaveLength(1))
    await act(async () => replies[0].say('A function that '))
    await waitFor(() => expect(result.current.messages.at(-1)?.content).toBe('A function that '))
    act(() => result.current.stop())
    await waitFor(() => expect(result.current.busy).toBe(false))
    expect(result.current.messages.at(-1)?.content).toBe('A function that ')
    expect(result.current.error).toBeNull()
  })
})

describe('the tutor panel', () => {
  function Panel() {
    const tutor = useTutor('item:1')
    return <TutorPanel tutor={tutor} />
  }
  function Hinted({ hints }: { hints?: boolean }) {
    const tutor = useTutor('item:1')
    return <TutorPanel tutor={tutor} hints={hints} />
  }

  it('offers H for a hint only where there are hints', () => {
    const { rerender } = render(<Hinted hints />)
    expect(screen.getByText(/^Stuck\?/).textContent).toMatch(/or press H for a hint/)
    rerender(<Hinted />)
    expect(screen.getByText(/^Stuck\?/).textContent).toMatch(/^Stuck\? Ask a question\. The tutor guides/)
  })

  it('clears what you typed only once it is sent, and offers Stop while the reply comes', async () => {
    render(<Panel />)
    const box = screen.getByPlaceholderText('Ask the tutor…') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'What is a closure?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(box.value).toBe('')
    expect(await screen.findByRole('button', { name: 'Stop the reply' })).toBeTruthy()
    // A second question typed while it replies stays in the box (Enter can't send it yet).
    fireEvent.change(box, { target: { value: 'And a generator?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('And a generator?')
    expect(chats).toHaveLength(1)
  })
})
