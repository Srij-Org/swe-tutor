// The Map: the brain in 3D where it can be drawn (WebGL), the graph and the list, and T round the three. The brain's own
// drawing needs WebGL, so here the scene is absent (or, for pointing at it, a stand-in) and only what sits over it is
// driven: regions, finding a topic, its card, Esc, what was added, and the week. Where the graph puts its topics, and
// what it's looked at from, is graphLayout.test.ts's; real scrolling and dragging are e2e/map.spec.ts's.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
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
  topics: G.topics.map((t) => ({
    ...t, heat: t.edge ? 0.5 : 0, recall: t.edge ? 0.82 : 0, cooling: t.edge > 0, next_review: t.edge ? new Date(Date.now() - 60_000).toISOString() : null,
  })),
} as unknown as BrainData

let history: BrainHistory

afterEach(() => act(() => publishRetry(null)))
beforeEach(() => {
  brainView.drawable = true
  history = { today: day(0), events: [] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/graph')) return json(G)
      if (url.endsWith('/brain/history')) return json(history)
      if (url.endsWith('/brain')) return json(BRAIN)
      if (url.endsWith('/frontier')) return json({ topics: ['math-vectors'] })
      if (url.endsWith('/sessions/focus')) return json({ session_id: 7 })
      return json({})
    }),
  )
})

function Where() {
  const l = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <p data-testid="where">{l.pathname + l.search}</p>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
      <button type="button" onClick={() => navigate('/map?view=list')}>
        The list, afresh
      </button>
    </>
  )
}
const where = () => screen.getByTestId('where').textContent
const asked = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(path)).length

function show(path = '/map') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/map" element={<MapPage />} />
          <Route path="*" element={<p>Another page</p>} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Map', () => {
  it('opens on the brain, and T goes on to the graph, the list and back', async () => {
    show()
    expect(await screen.findByRole('navigation', { name: 'Regions' })).toBeTruthy()
    const view = () => within(screen.getByRole('radiogroup', { name: 'Map view' })).getByRole('radio', { checked: true }).textContent
    expect(view()).toBe('Brain')
    fireEvent.keyDown(window, { key: 't' })
    expect(view()).toBe('Graph')
    expect(screen.getByRole('application', { name: 'Topics, and what each needs' })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Regions' })).toBeNull()
    fireEvent.keyDown(window, { key: 't' })
    expect(view()).toBe('List')
    expect(screen.getByRole('button', { name: /^Maths for ML/ })).toBeTruthy()
    fireEvent.keyDown(window, { key: 't' })
    expect(view()).toBe('Brain')
    expect(screen.getByRole('navigation', { name: 'Regions' })).toBeTruthy()
  })

  it('passes axe', async () => {
    show()
    await screen.findByRole('navigation', { name: 'Regions' })
    await expectAccessible()
  })

  it('is the graph and the list where the brain cannot be drawn', async () => {
    brainView.drawable = false
    show('/map?view=brain')
    expect(await screen.findByRole('application')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Brain' })).toBeNull()
    for (const graph of [null, 'the graph again']) {
      fireEvent.keyDown(window, { key: 't' })
      expect(!!screen.queryByRole('application')).toBe(!!graph)
    }
  })

  it('shows the graph, and a way to try again, when the brain couldn’t load', async () => {
    show()
    await screen.findByRole('navigation', { name: 'Regions' })
    const again = vi.fn()
    act(() => publishRetry(again))
    expect(screen.getByRole('application')).toBeTruthy()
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
    expect(where()).toBe('/map')
    fireEvent.click(within(regions).getByRole('button', { name: /Maths for ML/ }))
    expect(where()).toBe('/map?track=maths')
  })

  it('lets a narrow window choose a region from a menu, not only by clicking the brain', async () => {
    show()
    const menu = await screen.findByRole('combobox', { name: 'Region' })
    fireEvent.change(menu, { target: { value: 'maths' } })
    expect(where()).toBe('/map?track=maths')
    fireEvent.change(menu, { target: { value: '' } })
    expect(where()).toBe('/map')
  })

  it('search takes the arrow keys: Down moves through what was found, Enter opens that one', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic' })
    fireEvent.change(search, { target: { value: 'o' } })
    const found = within(screen.getByRole('listbox', { name: 'Topics found' })).getAllByRole('option')
    expect(found.map((f) => f.textContent!.trim())).toEqual(['An older addition', 'Vectors', 'The roofline model', 'GPUs and accelerators']) // the best match first
    expect(found[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(found[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'Vectors' })).toBeTruthy()
  })

  it('finds a topic and shows its card, with its recall; Esc closes it', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic' })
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

describe('where you are on the Map', () => {
  it('is in the address: Back from a topic finds the view, and the topic picked', async () => {
    show('/map?view=graph&track=systems')
    fireEvent.click(await screen.findByRole('link', { name: /^The roofline model/ }))
    expect(where()).toBe('/map?view=graph&track=systems&topic=sys-roofline')
    fireEvent.click(screen.getByRole('link', { name: 'Open topic' }))
    expect(where()).toBe('/topic/sys-roofline')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('heading', { name: 'The roofline model' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Graph' }).getAttribute('aria-checked')).toBe('true')
  })

  it('goes back a region at a time, but not back through the views or what you picked', async () => {
    show()
    const regions = await screen.findByRole('navigation', { name: 'Regions' })
    fireEvent.click(within(regions).getByRole('button', { name: /Maths for ML/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Vectors/ }))
    fireEvent.keyDown(window, { key: 't' })
    expect(where()).toBe('/map?track=maths&topic=math-vectors&view=graph')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(where()).toBe('/map')
  })

  it('goes with you to another view: the graph shows the region’s track, and the list has it open', async () => {
    show('/map?track=maths')
    await screen.findByRole('navigation', { name: 'Regions' })
    fireEvent.keyDown(window, { key: 't' })
    expect((screen.getByRole('combobox', { name: 'Track' }) as HTMLSelectElement).value).toBe('maths')
    fireEvent.keyDown(window, { key: 't' })
    expect(screen.getByRole('button', { name: /^Maths for ML/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /^Computer systems/ }).getAttribute('aria-expanded')).toBe('false')
  })
})

describe('the Graph', () => {
  const graph = () => document.querySelector<HTMLElement>('.react-flow')!
  const box = (name: RegExp) => within(graph()).findByText(name)
  const open = async (at = '/map', first = /^Vectors/) => {
    show(at)
    fireEvent.click(await screen.findByRole('radio', { name: 'Graph' }))
    await box(first)
  }
  const pickedOne = () => document.getElementById(graph().getAttribute('aria-activedescendant') ?? '')?.getAttribute('aria-label')

  it('is one stop for Tab', async () => {
    await open()
    expect([graph(), ...graph().querySelectorAll<HTMLElement>('[tabindex], a, button')].filter((e) => e.tabIndex >= 0)).toEqual([graph()])
  })

  it('finds a topic that isn’t among those shown, and goes to where it is', async () => {
    await open()
    fireEvent.change(screen.getByRole('combobox', { name: 'Track' }), { target: { value: 'maths' } })
    await waitFor(() => expect(within(graph()).queryByText(/^GPUs/)).toBeNull())
    const field = screen.getByLabelText(/^Find a topic/)
    fireEvent.change(field, { target: { value: 'gpu' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'GPUs and accelerators' })).toBeTruthy()
    expect(await box(/^GPUs/)).toBeTruthy()
    expect((screen.getByRole('combobox', { name: 'Track' }) as HTMLSelectElement).value).toBe('systems')
  })

  it('opens the topic you double-click, though its card is under the second click', async () => {
    await open()
    const at = { clientX: 700, clientY: 300 }
    fireEvent.click(await box(/^Vectors/), { ...at, detail: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }), { ...at, detail: 2 })
    await act(async () => {}) // (Study would ask for a session a moment after the click)
    expect(asked('/sessions/focus')).toBe(0)
    expect(where()).toBe('/topic/math-vectors')
  })

  it('lets you click Study on a topic’s card once you’ve looked at it', async () => {
    await open()
    fireEvent.click(await box(/^Vectors/), { clientX: 700, clientY: 300, detail: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }), { clientX: 1000, clientY: 320, detail: 1 })
    await waitFor(() => expect(where()).toBe('/session/7'))
  })

  it('opens on what’s ready to start, and shows the rest when asked', async () => {
    await open()
    expect(screen.getByText('1 topic ready to start, with what each builds on.')).toBeTruthy()
    expect(within(graph()).queryByText(/^GPUs/)).toBeNull()
    fireEvent.keyDown(window, { key: '0' })
    expect(await screen.findByText('All 4 topics.')).toBeTruthy()
    expect(where()).toBe('/map?view=graph&show=all')
    fireEvent.click(screen.getByRole('radio', { name: 'Started' }))
    expect(await screen.findByText("The 1 topic you've started.")).toBeTruthy()
  })

  it('takes the arrow keys from topic to topic, Enter to open one, and Esc to let it go', async () => {
    await open('/map?track=systems', /^GPUs/)
    const key = (k: string) => fireEvent.keyDown(graph(), { key: k })
    act(() => graph().focus())
    key('ArrowRight')
    expect(pickedOne()).toBe('GPUs and accelerators, in progress, level 2 of 3')
    key('ArrowRight')
    expect(pickedOne()).toBe('The roofline model, needs prerequisites, level 0 of 3') // what it unlocks
    key('Escape')
    expect(pickedOne()).toBeUndefined()
    key('Enter') // nothing's picked
    expect(where()).toBe('/map?track=systems&view=graph')
    key('ArrowRight')
    key('Enter')
    expect(where()).toBe('/topic/sys-gpus')
  })

  it('passes axe, with a topic picked and without', async () => {
    await open()
    await expectAccessible()
    fireEvent.click(await box(/^Vectors/))
    await expectAccessible()
  })
})

describe('the List', () => {
  const open = async () => {
    show('/map?view=list')
    return screen.findByRole('button', { name: /^Computer systems/ })
  }
  const lines = () => [...document.querySelectorAll('[data-row]')].map((r) => r.children[1].firstChild!.textContent)

  it('has a line for each track; opened, one for each topic, with its level and when it’s next reviewed', async () => {
    const systems = await open()
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
    await waitFor(() => expect(systems.textContent).toBe('Computer systems1/3 topics lit1 review due'))
    fireEvent.click(systems)
    expect(lines()).toEqual(['Computer systems', 'GPUs and accelerators', 'The roofline model', 'An older addition', 'Maths for ML'])
    const gpus = screen.getByRole('link', { name: /^GPUs/ })
    expect(gpus.getAttribute('href')).toBe('/topic/sys-gpus')
    expect(gpus.textContent).toContain('L2 of 3')
    expect(gpus.textContent).toContain('review due now')
    fireEvent.click(screen.getByRole('button', { name: 'Open all' }))
    expect(screen.getByRole('link', { name: /^Vectors/ }).textContent).toContain('ready to start')
    fireEvent.click(screen.getByRole('button', { name: 'Fold all' }))
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
  })

  it('goes from line to line with the arrows, which open and fold tracks too', async () => {
    const systems = await open()
    act(() => systems.focus())
    const press = (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key })
      return document.activeElement!.children[1].firstChild!.textContent
    }
    expect(press('ArrowRight')).toBe('Computer systems') // opened
    expect(press('ArrowRight')).toBe('GPUs and accelerators')
    expect(press('ArrowDown')).toBe('The roofline model')
    expect(press('ArrowLeft')).toBe('Computer systems')
    expect(press('ArrowLeft')).toBe('Computer systems') // folded
    expect(press('ArrowDown')).toBe('Maths for ML')
    expect(press('ArrowDown')).toBe('Maths for ML') // the last
    expect(press('Home')).toBe('Computer systems')
    expect(press('End')).toBe('Maths for ML')
  })

  it('shows only what you’re looking for, whichever tracks were open; Enter opens the best match', async () => {
    await open()
    const field = screen.getByRole('searchbox', { name: 'Find a topic' })
    fireEvent.change(field, { target: { value: 'roof' } })
    expect(lines()).toEqual(['Computer systems', 'The roofline model'])
    expect(screen.getByText('1 topic found')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
    fireEvent.change(field, { target: { value: 'xyz' } })
    expect(screen.getByText('No topic matches “xyz”')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show them all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ready to learn now' }))
    expect(lines()).toEqual(['Maths for ML', 'Vectors'])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
    fireEvent.change(field, { target: { value: 'vec' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(where()).toBe('/topic/math-vectors')
  })

  it('is as you left it on Back, and folded when you open it afresh', async () => {
    fireEvent.click(await open())
    fireEvent.click(screen.getByRole('link', { name: /^GPUs/ }))
    expect(where()).toBe('/topic/sys-gpus')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('link', { name: /^GPUs/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /^GPUs/ }))
    fireEvent.click(screen.getByRole('button', { name: 'The list, afresh' }))
    expect(await screen.findByRole('button', { name: /^Computer systems/ })).toBeTruthy()
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
  })

  it('asks for review dates only once it’s open, and says so if they don’t come', async () => {
    brainView.drawable = false
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => (String(url).endsWith('/brain') ? new Response('{}', { status: 500 }) : answer(url, init)))
    show('/map?view=graph')
    await screen.findByRole('application')
    expect(asked('/brain')).toBe(0)
    fireEvent.keyDown(window, { key: 't' })
    expect(await screen.findByText("The review dates didn't load.")).toBeTruthy()
    expect(lines()).toEqual(['Computer systems', 'Maths for ML'])
    vi.mocked(fetch).mockImplementation(answer)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('1 review due')).toBeTruthy()
  })

  it('passes axe', async () => {
    fireEvent.click(await open())
    await expectAccessible()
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
