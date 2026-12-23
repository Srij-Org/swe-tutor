// The brain's space on Today and what is said about it there: where the space is, the labels under the brain, and the
// region under the pointer. The brain itself needs WebGL, so a stand-in says where things are on it.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, BrainTopic, Today } from '../api'
import { expectAccessible } from '../test/axe'
import { BrainRoom } from './BrainRoom'
import type { BrainScene } from './scene'
import { publishScene, useBrainRoom } from './stage'

const topic = (id: string, track: string, heat: number, edge: number, cooling = false) =>
  ({ id, name: id, track_id: track, edge, target: 4, state: edge ? 'learning' : 'frontier', heat, recall: 0.5, cooling, added_on: null }) as BrainTopic
const BRAIN: BrainData = {
  tracks: [
    { id: 'python', name: 'Python', order: 0, lit: 1, total: 2 },
    { id: 'systems', name: 'Computer systems', order: 1, lit: 1, total: 3 },
    { id: 'maths', name: 'Maths', order: 2, lit: 0, total: 1 },
  ],
  topics: [topic('lists', 'python', 0.8, 3), topic('caches', 'systems', 0.3, 1, true), topic('vectors', 'maths', 0, 0)],
  edges: [],
  summary: { lit: 2, total: 6, cooling: 1 },
}
const TODAY = { frontier: [{ topic_id: 'vectors', name: 'Vectors', level: 0, target: 3 } as Today['frontier'][number]] }

/** Where each topic is on the brain, as fractions of its space; `far` when it's on the side facing away. */
const spots: Record<string, { x: number; y: number; far?: boolean }> = {}
let size = { width: 700, height: 450 }
let nextFrame = () => {}
let shown: string | null = null

const scene = {
  resting: {},
  lead: ([id]: string[]) => {
    const { x, y, far } = spots[id]
    const at = { x: x * size.width, y: y * size.height }
    return { topic: far ? null : id, ...at, now: () => ({ ...at, front: true }) }
  },
  addFrameListener: (draw: () => void) => {
    nextFrame = draw
    return () => {}
  },
  halfOf: () => 'left',
  regionAt: (x: number) => (x < 0 ? null : x < 350 ? 'python' : 'systems'),
  reveal: (track: string | null) => (shown = track),
} as unknown as BrainScene

beforeEach(() => {
  Object.assign(spots, { lists: { x: 0.8, y: 0.5 }, caches: { x: 0.2, y: 0.4 }, vectors: { x: 0.5, y: 0.6 } })
  size = { width: 700, height: 450 }
  shown = null
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => size.width)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => size.height)
})
afterEach(() => {
  act(() => publishScene(null))
  vi.restoreAllMocks()
})

function Room() {
  const room = useBrainRoom()
  return <p data-testid="room">{room ? [room.left, room.top, room.right, room.bottom].join(' ') : 'none'}</p>
}
function open() {
  return render(
    <MemoryRouter>
      <BrainRoom brain={BRAIN} today={TODAY}>
        <p>2 of 6 topics lit</p>
      </BrainRoom>
      <Room />
    </MemoryRouter>,
  )
}
const labels = () => screen.getAllByRole('listitem').map((li) => ({ link: li.querySelector('a')!, left: parseFloat(li.style.left), width: parseFloat(li.style.width) }))
const resize = (width: number, height: number) => {
  size = { width, height }
  act(() => void window.dispatchEvent(new Event('resize')))
}

describe('the space a page leaves the brain', () => {
  it('is where its box is, again after the window changes size, and nowhere once the page has gone', () => {
    const page = open()
    const room = () => screen.getByTestId('room').textContent
    expect(room()).toBe('0 0 700 450')
    resize(1200, 700)
    expect(room()).toBe('0 0 1200 700')
    page.unmount()
    render(<Room />)
    expect(room()).toBe('none')
  })
})

describe('the labels under the brain', () => {
  it('stand from left to right as what they’re about does, each a link to its track on the Map', async () => {
    open()
    expect(screen.queryByRole('list', { name: 'On your brain' })).toBeNull() // nothing to point at yet
    act(() => publishScene(scene))
    expect(labels().map(({ link }) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['01Computer systems cooling · 1 topic due', '/map?track=systems'],
      ['02Vectors next · ready to start', '/map?track=maths'],
      ['03Python hottest · 1/1 lit', '/map?track=python'],
    ])
    await expectAccessible()
  })

  it.each([['left', 0.05], ['right', 0.95]])('never overlap or run past the brain’s space, all at its %s end, before and after a resize', (_, end) => {
    Object.assign(spots, { lists: { x: end, y: 0.5 }, caches: { x: end - 0.02, y: 0.4 }, vectors: { x: end + 0.02, y: 0.6 } })
    act(() => publishScene(scene))
    open()
    for (const [width, height] of [[700, 450], [1300, 800], [560, 360]]) {
      resize(width, height)
      const all = labels()
      expect(all).toHaveLength(3)
      all.forEach(({ left, width: w }, i) => {
        expect(left).toBeGreaterThanOrEqual(0)
        expect(left + w).toBeLessThanOrEqual(all[i + 1]?.left ?? width)
      })
    }
  })

  it('stand in rows where there isn’t the width, their numbers beside what can be seen', () => {
    act(() => publishScene(scene))
    spots.vectors.far = true
    open()
    resize(420, 270)
    expect(labels().map(({ link, left }) => [link.textContent!.slice(0, 5), left])).toEqual([['01Com', NaN], ['02Vec', NaN], ['03Pyt', NaN]])
    const numbers = [...document.querySelectorAll('svg text')].filter((t) => !t.classList.contains('hidden')).map((t) => t.textContent)
    expect(numbers).toEqual(['01', '03'])
  })

  it('point with a dashed line at the brain’s edge when a topic is on its far side', () => {
    act(() => publishScene(scene))
    spots.caches.far = true
    open()
    const [caches, vectors] = document.querySelectorAll('svg > g')
    expect(caches.querySelector('line')!.getAttribute('stroke-dasharray')).toBeTruthy()
    expect(caches.querySelector('circle')!.classList.contains('hidden')).toBe(true)
    expect(vectors.querySelector('line')!.getAttribute('stroke-dasharray')).toBeNull()
  })

  it('keep their lines on the brain as it moves', () => {
    act(() => publishScene(scene))
    open()
    const ring = () => Number(document.querySelector('svg > g circle')!.getAttribute('cx'))
    const before = ring()
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: -30, top: 0 } as DOMRect) // (as if it had moved right)
    act(nextFrame)
    expect(ring()).toBe(before + 30)
  })
})

describe('pointing at the brain', () => {
  it('names the region and shows what isn’t started in it, until you leave', () => {
    act(() => publishScene(scene))
    open()
    const space = document.querySelector('.absolute.inset-0')!
    fireEvent.pointerMove(space, { clientX: 100, clientY: 100 })
    expect(screen.getByText('Python', { selector: 'span.opacity-100' }).textContent).toBe('Python 1/2 lit')
    expect(shown).toBe('python')
    fireEvent.pointerMove(space, { clientX: 500, clientY: 100 })
    expect(screen.getByText('Computer systems', { selector: 'span.opacity-100' }).textContent).toBe('Computer systems 1/3 lit')
    expect(shown).toBe('systems')
    fireEvent.pointerLeave(space)
    expect(document.querySelector('span.opacity-100')).toBeNull()
    expect(shown).toBeNull()
  })
})
