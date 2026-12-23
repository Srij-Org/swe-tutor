// The Map: the brain in 3D where it can be drawn (WebGL, dark theme), the flat graph otherwise, and
// T between them. The brain's own drawing needs WebGL, so here the scene is absent (or, for pointing at
// it, a stand-in) and only what sits over it is driven: regions, finding a topic, its card, Esc, what was
// added, and the week.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, GraphData, GraphTopic } from '../api'
import type { BrainHistory } from '../brain/replay'
import type { BrainScene } from '../brain/scene'
import { publishRetry, publishScene, useBrainClaim } from '../brain/stage'
import { MapPage } from './MapPage'
import { expectAccessible } from '../test/axe'

const brainView = vi.hoisted(() => ({ drawable: true }))
vi.mock('../brain/stage', async (original) => ({
  ...(await original<typeof import('../brain/stage')>()),
  useBrainDrawable: () => brainView.drawable,
}))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)

const topic = (id: string, name: string, track: string, extra: Partial<GraphTopic> = {}): GraphTopic => ({
  id, name, track_id: track, state: 'locked', edge: 0, target: 3, order: 0, added_on: null, added_from: null, ...extra,
})

const G: GraphData = {
  tracks: [
    { id: 'systems', name: 'Computer systems', description: '', weight: 1, order: 0 },
    { id: 'maths', name: 'Maths for ML', description: '', weight: 1, order: 1 },
  ],
  topics: [
    topic('sys-gpus', 'GPUs and accelerators', 'systems', { order: 0, edge: 2, state: 'learning' }),
    topic('sys-roofline', 'The roofline model', 'systems', { order: 1, added_on: day(1), added_from: 'Research: speed' }),
    topic('sys-old', 'An older addition', 'systems', { order: 2, added_on: day(60), added_from: 'Curriculum research' }),
    topic('math-vectors', 'Vectors', 'maths', { state: 'frontier' }),
  ],
  edges: [{ from: 'sys-gpus', to: 'sys-roofline', level: 2 }],
}

const BRAIN = {
  tracks: [],
  edges: G.edges,
  summary: { lit: 1, total: 4, cooling: 1 },
  topics: G.topics.map((t) => ({ ...t, heat: t.edge ? 0.5 : 0, recall: t.edge ? 0.82 : 0, cooling: t.edge > 0 })),
} as unknown as BrainData

let history: BrainHistory

beforeEach(() => {
  brainView.drawable = true
  history = { today: day(0), events: [] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/graph')) return json(G)
      if (url.endsWith('/brain/history')) return json(history)
      if (url.endsWith('/brain')) return json(BRAIN)
      return json({})
    }),
  )
})

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search}</p>
}

function show(path = '/map') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/map"
            element={
              <>
                <MapPage />
                <Where />
              </>
            }
          />
          <Route path="/topic/:id" element={<p>Topic page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Map', () => {
  it('opens on the brain, and T switches to the flat graph and back', async () => {
    show()
    expect(await screen.findByRole('navigation', { name: 'Regions' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Brain' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(window, { key: 't' })
    expect(await screen.findByRole('searchbox', { name: 'Find a topic on the graph' })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Regions' })).toBeNull()
    fireEvent.keyDown(window, { key: 't' })
    expect(screen.getByRole('navigation', { name: 'Regions' })).toBeTruthy()
  })

  it('passes axe', async () => {
    show()
    await screen.findByRole('navigation', { name: 'Regions' })
    await expectAccessible()
  })

  it('is the flat graph alone where the brain cannot be drawn', async () => {
    brainView.drawable = false
    show()
    expect(await screen.findByRole('searchbox', { name: 'Find a topic on the graph' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Brain' })).toBeNull()
    fireEvent.keyDown(window, { key: 't' })
    expect(screen.queryByRole('navigation', { name: 'Regions' })).toBeNull()
  })

  it('shows the graph, and a way to try again, when the brain couldn’t load', async () => {
    show()
    await screen.findByRole('navigation', { name: 'Regions' })
    const again = vi.fn()
    act(() => publishRetry(again))
    expect(await screen.findByRole('searchbox', { name: 'Find a topic on the graph' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/The brain didn't load/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(again).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('radio', { name: 'Graph' })) // the graph is what you want: nothing's wrong
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => publishRetry(null))
    fireEvent.click(screen.getByRole('radio', { name: 'Brain' }))
    expect(screen.getByRole('navigation', { name: 'Regions' })).toBeTruthy()
  })

  it('lists interview technique as a region but counts only the brain’s lobes', async () => {
    G.tracks.push({ id: 'interviewing', name: 'Interview technique', description: '', weight: 0.1, order: 19 })
    G.topics.push(topic('iv-design-estimates', 'Estimates in a design interview', 'interviewing'))
    try {
      show()
      const regions = await screen.findByRole('navigation', { name: 'Regions' })
      expect(within(regions).getByRole('button', { name: /Interview technique\s*0\/1/ })).toBeTruthy()
      expect(screen.getByText(/topics lit, in 2 regions/)).toBeTruthy()
    } finally {
      G.tracks.pop()
      G.topics.pop()
    }
  })

  it('lists a region’s topics, and choosing it again leaves it', async () => {
    show('/map?track=systems')
    const regions = await screen.findByRole('navigation', { name: 'Regions' })
    expect(within(regions).getByRole('button', { name: /Computer systems\s*1\/3/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('1/3 lit')).toBeTruthy()
    expect(screen.getByRole('button', { name: /An older addition/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Vectors/ })).toBeNull()
    fireEvent.click(within(regions).getByRole('button', { name: /Computer systems/ }))
    expect(screen.getByTestId('where').textContent).toBe('/map')
    fireEvent.click(within(regions).getByRole('button', { name: /Maths for ML/ }))
    expect(screen.getByTestId('where').textContent).toBe('/map?track=maths')
  })

  it('lets a narrow window choose a region from a menu, not only by clicking the brain', async () => {
    show()
    const menu = await screen.findByRole('combobox', { name: 'Region' })
    fireEvent.change(menu, { target: { value: 'maths' } })
    expect(screen.getByTestId('where').textContent).toBe('/map?track=maths')
    fireEvent.change(menu, { target: { value: '' } })
    expect(screen.getByTestId('where').textContent).toBe('/map')
  })

  it('search takes the arrow keys: Down moves through what was found, Enter opens that one', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic in the brain' })
    fireEvent.change(search, { target: { value: 'o' } }) // GPUs and accelerators, The roofline model, An older addition, Vectors
    const found = within(screen.getByRole('listbox', { name: 'Topics found' })).getAllByRole('option')
    expect(found[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(found[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'The roofline model' })).toBeTruthy()
  })

  it('finds a topic and shows its card, with its recall; Esc closes it', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic in the brain' })
    fireEvent.keyDown(window, { key: '/' })
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'gpu' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'GPUs and accelerators' })).toBeTruthy()
    expect(await screen.findByText(/recall 82%/)).toBeTruthy()
    expect(screen.getByText(/due for review/)).toBeTruthy()
    expect(screen.getByText('The roofline model')).toBeTruthy() // what it unlocks
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('heading', { name: 'GPUs and accelerators' })).toBeNull()
  })

  it('lists only what was added in the last three weeks', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Recently added 1/ }))
    expect(screen.getByRole('button', { name: /The roofline model/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /An older addition/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /GPUs and accelerators/ })).toBeNull()
  })

  it('scrubs back through the week when something was lit in it', async () => {
    history = { today: day(0), events: [{ topic: 'sys-gpus', level: 1, kind: 'learned', day: day(2) }, { topic: 'sys-gpus', level: 2, kind: 'learned', day: day(1) }] }
    show()
    const slider = await screen.findByRole('slider', { name: 'Day' })
    expect(slider.getAttribute('aria-valuetext')).toBe('now')
    expect(screen.getByText('since last week').parentElement!.textContent).toContain('+2 levels, 1 newly lit')
    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^end of /)
  })

  it('says so when nothing was lit in the last week', async () => {
    show()
    expect(await screen.findByText('nothing new lit in the last week')).toBeTruthy()
  })
})

describe('holding the brain', () => {
  function Held() {
    const framing = useBrainClaim()?.framing
    return <p data-testid="held">{framing ? [framing.mode, framing.mode === 'orbit' && framing.lobe].filter(Boolean).join(' ') : 'nowhere'}</p>
  }
  const open = (at: string, answer: () => Promise<Response> = () => new Promise(() => {})) => {
    vi.stubGlobal('fetch', vi.fn(answer)) // (or the map is still loading)
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[at]}>
          <MapPage />
          <Held />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const held = () => screen.getByTestId('held').textContent

  it('starts as the page opens, not once its topics have loaded, so the brain comes straight here', () => {
    open('/map')
    expect(screen.getByRole('status').textContent).toContain('Loading the map')
    expect(held()).toBe('orbit')
  })

  it('goes straight to the region in the address', () => {
    open('/map?track=maths')
    expect(held()).toBe('orbit maths')
  })

  it('ends if the map can’t load, so the brain isn’t behind the words that say so', async () => {
    open('/map', async () => new Response('{}', { status: 500 }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(held()).toBe('nowhere')
  })

  it('ends with the brain put away, for the graph', () => {
    open('/map')
    fireEvent.keyDown(document.body, { key: 't' })
    expect(held()).toBe('nowhere')
  })
})

describe('pointing at the brain', () => {
  // A stand-in for the scene: it says what is under the pointer, and keeps what it was asked to show.
  const brain = document.createElement('div')
  const under = { topic: null as string | null, region: null as string | null }
  const shows = {
    lines: null as string | null, focus: null as Set<string> | null, region: null as string | null, inView: true,
    lit: null as string | null, turnedTo: [] as string[],
  }
  let nextFrame = () => {}
  const scene = {
    renderer: { domElement: brain },
    pick: () => under.topic,
    regionAt: () => under.region,
    reveal: (track: string | null) => (shows.region = track),
    spotlight: (track: string | null) => (shows.lit = track),
    turnTo: (track: string) => shows.turnedTo.push(track),
    select: (id: string | null) => {
      shows.lines = id
      return new Set(id ? [id, 'sys-roofline'] : [])
    },
    focus: (ids: Set<string> | null) => (shows.focus = ids),
    screenOf: () => ({ x: 300, y: 200, front: shows.inView }),
    addFrameListener: (draw: () => void) => {
      nextFrame = draw
      return () => {}
    },
    flyTo: () => {},
    flyToLobe: () => {},
    recentre: () => {},
    home: () => {},
  } as unknown as BrainScene

  const point = (topic: string | null, region: string | null, at = { clientX: 300, clientY: 200 }, buttons = 0) => {
    Object.assign(under, { topic, region })
    fireEvent.pointerMove(brain, { ...at, buttons })
  }

  beforeEach(async () => {
    Object.assign(shows, { lines: null, focus: null, region: null, inView: true, lit: null, turnedTo: [] })
    publishScene(scene)
    show()
    await screen.findByRole('navigation', { name: 'Regions' })
  })
  afterEach(() => act(() => publishScene(null)))

  it('draws a topic’s lines while you point at it, and dims nothing', () => {
    point('sys-gpus', 'systems')
    expect(shows).toMatchObject({ lines: 'sys-gpus', focus: null })
    point(null, 'systems')
    expect(shows.lines).toBeNull()
  })

  it('keeps a picked topic’s lines while you point at others', () => {
    point('sys-gpus', 'systems')
    fireEvent.pointerDown(brain, { clientX: 300, clientY: 200 })
    fireEvent.click(brain, { clientX: 300, clientY: 200 })
    expect(screen.getByRole('heading', { name: 'GPUs and accelerators' })).toBeTruthy()
    point('math-vectors', 'maths')
    expect(shows.lines).toBe('sys-gpus')
    expect([...shows.focus!]).toEqual(['sys-gpus', 'sys-roofline'])
  })

  it('shows what isn’t started in the region you point at, until you leave the brain or turn it', () => {
    point(null, 'systems')
    expect(shows.region).toBe('systems')
    fireEvent.pointerLeave(brain)
    expect(shows.region).toBeNull()

    point('sys-old', 'systems')
    fireEvent.pointerDown(brain, { clientX: 300, clientY: 200 })
    point('sys-old', 'systems', { clientX: 303, clientY: 201 }, 1) // a hand isn't quite still as it clicks
    expect(shows).toMatchObject({ region: 'systems', lines: 'sys-old' })
    point('sys-old', 'systems', { clientX: 340, clientY: 210 }, 1)
    expect(shows).toMatchObject({ region: null, lines: null })
  })

  describe('from the list of regions', () => {
    const row = (name: string) => within(screen.getByRole('navigation', { name: 'Regions' })).getByRole('button', { name: new RegExp(name) })
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    it('lights that part of the brain and shows its topics, and turns to it once you rest there', () => {
      fireEvent.pointerEnter(row('Computer systems'))
      expect(shows.lit).toBe('systems')
      expect([...shows.focus!]).toEqual(['sys-gpus', 'sys-roofline', 'sys-old'])
      vi.advanceTimersByTime(200)
      fireEvent.pointerLeave(row('Computer systems'))
      fireEvent.pointerEnter(row('Maths for ML'))
      expect(shows.lit).toBe('maths')
      vi.advanceTimersByTime(400)
      expect(shows.turnedTo).toEqual(['maths']) // passing over the other one didn't turn it
      fireEvent.pointerLeave(row('Maths for ML'))
      expect(shows).toMatchObject({ lit: null, focus: null })
    })

    it('does the same for the keyboard', () => {
      act(() => row('Maths for ML').focus())
      vi.advanceTimersByTime(400)
      expect(shows).toMatchObject({ lit: 'maths', turnedTo: ['maths'] })
      act(() => row('Maths for ML').blur())
      expect(shows.lit).toBeNull()
    })

    it('doesn’t turn away from a topic you’ve picked', () => {
      point('sys-gpus', 'systems')
      fireEvent.pointerDown(brain, { clientX: 300, clientY: 200 })
      fireEvent.click(brain, { clientX: 300, clientY: 200 })
      fireEvent.pointerEnter(row('Maths for ML'))
      vi.advanceTimersByTime(400)
      expect(shows).toMatchObject({ lit: 'maths', turnedTo: [] })
    })
  })

  it('fades the ring round a picked topic, and the line to its card, while the topic is out of sight', () => {
    point('sys-gpus', 'systems')
    fireEvent.pointerDown(brain, { clientX: 300, clientY: 200 })
    fireEvent.click(brain, { clientX: 300, clientY: 200 })
    const ring = () => Number(document.querySelector<SVGElement>('svg:has(> polyline)')!.style.opacity)
    expect(ring()).toBe(1)
    shows.inView = false // the brain has turned
    act(nextFrame)
    expect(ring()).toBeLessThan(0.5)
  })
})
