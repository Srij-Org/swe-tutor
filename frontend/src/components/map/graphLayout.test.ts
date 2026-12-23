import { describe, expect, it } from 'vitest'
import type { GraphData, GraphTopic } from '../../api'
import { curve, inSight, layoutNext, layoutTopics, neighbour, nextTopics, NODE_H, NODE_W, openingView, reach, visibleTopics, type Layout } from './graphLayout'

const topic = (id: string, track: string, state: GraphTopic['state'], edge = 0, order = 0): GraphTopic => ({
  id, name: id, track_id: track, state, edge, target: 3, order, added_on: null, added_from: null,
})

// a -> b -> c (python), b -> d (maths), e alone (maths, not started)
const G: GraphData = {
  tracks: [
    { id: 'python', name: 'Python', description: '', weight: 1, order: 1 },
    { id: 'maths', name: 'Maths', description: '', weight: 1, order: 0 },
  ],
  topics: [
    topic('a', 'python', 'done', 3), topic('b', 'python', 'frontier'), topic('c', 'python', 'locked'),
    topic('d', 'maths', 'locked'), topic('e', 'maths', 'ready'),
  ],
  edges: [{ from: 'a', to: 'b', level: 2 }, { from: 'b', to: 'c', level: 2 }, { from: 'b', to: 'd', level: 1 }],
}

/** A made-up curriculum: `n` ready topics, each building on two learned ones and unlocking one of its own. */
function many(n: number): GraphData {
  const learned = Array.from({ length: Math.ceil(n / 2) + 1 }, (_, i) => topic(`l${i}`, 'python', 'done', 3, i))
  const ready = Array.from({ length: n }, (_, i) => topic(`r${i}`, 'python', 'frontier', 0, i))
  const later = Array.from({ length: n }, (_, i) => topic(`u${i}`, 'python', 'locked', 0, i))
  return {
    tracks: G.tracks,
    topics: [...learned, ...ready, ...later],
    edges: ready.flatMap((_, i) => [
      { from: `l${i >> 1}`, to: `r${i}`, level: 2 },
      { from: `l${(i * 7 + 3) % learned.length}`, to: `r${i}`, level: 1 },
      { from: `r${i}`, to: `u${i}`, level: 2 },
    ]).filter((e, i, all) => all.findIndex((x) => x.from === e.from && x.to === e.to) === i),
  }
}
const best = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`)

describe('visibleTopics', () => {
  it('shows everything for the whole map', () => {
    expect(visibleTopics(G, 'all').ids.size).toBe(5)
  })
  it('shows what you’ve started, and only that', () => {
    expect([...visibleTopics(G, 'mine').ids]).toEqual(['a'])
  })
  it('shows a track with the prerequisites it pulls in, faintly', () => {
    const { ids, ghosts } = visibleTopics(G, 'maths')
    expect([...ids].sort()).toEqual(['b', 'd', 'e'])
    expect([...ghosts]).toEqual(['b'])
  })
})

describe('what’s next', () => {
  it('is the best of what’s ready, with what each builds on, faintly', () => {
    const { ids, ghosts } = nextTopics(many(9), ['r4', 'r0', 'r8'], 2)
    expect([...ids].sort()).toEqual(['l0', 'l2', 'l1', 'l3', 'r0', 'r4'].sort())
    expect([...ghosts].every((id) => id.startsWith('l'))).toBe(true)
  })

  it('shows as many as fit the frame at full size, and more in a bigger one', async () => {
    const g = many(40)
    const [small, big] = [{ w: 900, h: 600 }, { w: 1800, h: 1000 }]
    const [a, b] = await Promise.all([layoutNext(g, best(40), small), layoutNext(g, best(40), big)])
    for (const [l, frame] of [[a, small], [b, big]] as const) {
      expect(l.size.w).toBeLessThanOrEqual(frame.w)
      expect(l.size.h).toBeLessThanOrEqual(frame.h)
      expect(best(l.count).every((id) => l.pos.has(id))).toBe(true) // the best of them, in order
    }
    expect(a.count).toBeGreaterThanOrEqual(4)
    expect(b.count).toBeGreaterThan(a.count)
  })

  it('goes across the frame, not down one side of it', async () => {
    const l = await layoutNext(many(40), best(40), { w: 1200, h: 660 })
    expect(new Set([...l.pos.values()].map((p) => p.x)).size).toBeGreaterThan(2) // what's ready, and what it needs: 2
    for (const e of many(40).edges) if (l.pos.has(e.from) && l.pos.has(e.to)) expect(l.pos.get(e.from)!.x).toBeLessThan(l.pos.get(e.to)!.x)
  })

  it('adds what they unlock, while there is room for it', async () => {
    const few = await layoutNext(many(3), best(3), { w: 1400, h: 800 })
    expect([...few.ghosts].filter((id) => id.startsWith('u')).sort()).toEqual(['u0', 'u1', 'u2'])
    const more = await layoutNext(many(40), best(40), { w: 1400, h: 800 })
    expect([...more.ids].some((id) => id.startsWith('u'))).toBe(false)
  })

  it('still shows a few in a frame too small for them', async () => {
    const l = await layoutNext(many(40), best(40), { w: 300, h: 200 })
    expect(l.count).toBeGreaterThanOrEqual(3)
  })
})

describe('reach', () => {
  it('follows links all the way', () => {
    const unlocks = new Map([['a', ['b']], ['b', ['c', 'd']]])
    expect([...reach('a', unlocks)].sort()).toEqual(['b', 'c', 'd'])
    expect(reach('d', unlocks).size).toBe(0)
  })
  it('survives a cycle in bad data', () => {
    expect([...reach('x', new Map([['x', ['y']], ['y', ['x']]]))].sort()).toEqual(['x', 'y'])
  })
})

describe('curve', () => {
  it('leaves and arrives level, whatever happens between', () => {
    expect(curve([{ x: 0, y: 0 }, { x: 100, y: 40 }])).toBe('M 0 0 C 50 0 50 40 100 40')
    expect(curve([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 100, y: 40 }])).toBe('M 0 0 L 60 0 C 80 0 80 40 100 40')
    expect(curve([])).toBe('')
  })
})

describe('layoutTopics', () => {
  it('places every topic left to right and routes every link', async () => {
    const { pos, routes, size } = await layoutTopics(G, new Set(G.topics.map((t) => t.id)))
    expect(pos.size).toBe(5)
    expect(pos.get('b')!.x).toBeGreaterThan(pos.get('a')!.x + NODE_W - 1) // prerequisites come first
    expect(pos.get('c')!.x).toBeGreaterThan(pos.get('b')!.x)
    expect(routes.size).toBe(3)
    for (const points of routes.values()) expect(points.length).toBeGreaterThanOrEqual(2)
    expect(size.w).toBeGreaterThanOrEqual(Math.max(...[...pos.values()].map((p) => p.x + NODE_W)))
    expect(size.h).toBeGreaterThanOrEqual(Math.max(...[...pos.values()].map((p) => p.y + NODE_H)))
  })

  it('gives each link a line of its own: two never run along one another', async () => {
    const g = many(12)
    for (let i = 0; i < 6; i++) g.edges.push({ from: `l${i}`, to: `u${11 - i}`, level: 1 }) // past a column between
    const { routes } = await layoutTopics(g, new Set(g.topics.map((t) => t.id)))
    // Where they leave and arrive they meet; the bends between are each link's own.
    const bends = [...routes.values()].flatMap((points) => points.slice(1, -1).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`))
    expect(bends.length).toBeGreaterThan(4)
    expect(new Set(bends).size).toBe(bends.length)
  })
})

/** A layout with topics at given places, for the view's arithmetic. */
const at = (places: Record<string, [number, number]>, w: number, h: number): Layout => ({
  pos: new Map(Object.entries(places).map(([id, [x, y]]) => [id, { x, y }])), routes: new Map(), size: { w, h },
})
const FRAME = { w: 1000, h: 600 }
/** Whether a topic at `p` is wholly inside a frame seen through `v` (its right `covered` px behind a panel). */
const seen = (p: { x: number; y: number }, v: { x: number; y: number; zoom: number }, covered = 0) =>
  p.x * v.zoom + v.x >= 0 && (p.x + NODE_W) * v.zoom + v.x <= FRAME.w - covered && p.y * v.zoom + v.y >= 0 && (p.y + NODE_H) * v.zoom + v.y <= FRAME.h

describe('how the graph opens', () => {
  it('shows it all, centred and no larger than life, when that can be read', () => {
    const v = openingView(at({ a: [0, 0], b: [400, 300] }, 624, 360), FRAME, [])
    expect(v.zoom).toBe(1)
    expect(v).toMatchObject({ x: (FRAME.w - 624) / 2, y: (FRAME.h - 360) / 2 })
    expect(openingView(at({ a: [0, 0] }, 1300, 600), FRAME, []).zoom).toBeCloseTo((FRAME.w - 40) / 1300)
  })

  it('otherwise shows the part with what comes first', () => {
    const l = at({ far: [0, 0], x: [3000, 2000], y: [3300, 2100] }, 6000, 4000)
    const v = openingView(l, FRAME, ['x', 'y'])
    expect(v.zoom).toBeGreaterThanOrEqual(0.6)
    expect(seen(l.pos.get('x')!, v) && seen(l.pos.get('y')!, v)).toBe(true)
  })

  it('and where those are spread too wide, the place with the most of them', () => {
    const l = at({ x: [0, 0], p: [4000, 3000], q: [4100, 3100], r: [4200, 3200] }, 6000, 4000)
    const v = openingView(l, FRAME, ['x', 'p', 'q', 'r'])
    expect(v.zoom).toBeGreaterThanOrEqual(0.6)
    for (const id of ['p', 'q', 'r']) expect(seen(l.pos.get(id)!, v), id).toBe(true)
  })

  it('shows somewhere worth reading even when nothing comes first', () => {
    const l = at({ p: [4000, 3000], q: [4100, 3100] }, 6000, 4000)
    const v = openingView(l, FRAME, [])
    expect(seen(l.pos.get('p')!, v)).toBe(true)
  })
})

describe('bringing a topic into sight', () => {
  const v = { x: 0, y: 0, zoom: 1 }
  it('moves nothing when it already is', () => {
    expect(inSight({ x: 300, y: 200 }, v, FRAME)).toEqual(v)
  })
  it('moves only as far as clears the panel that opens beside it', () => {
    const to = inSight({ x: 700, y: 200 }, v, FRAME, 360)
    expect(to.y).toBe(0)
    expect(seen({ x: 700, y: 200 }, to, 360)).toBe(true)
    expect(to.x).toBeGreaterThan(-400)
  })
  it('centres one that was nowhere near', () => {
    const p = { x: 5000, y: 3000 }
    const to = inSight(p, v, FRAME)
    expect(p.x + NODE_W / 2 + to.x).toBeCloseTo(FRAME.w / 2)
    expect(p.y + NODE_H / 2 + to.y).toBeCloseTo(FRAME.h / 2)
  })
})

describe('the arrow keys', () => {
  it('go along links, to what a topic needs or unlocks, and up and down its column', () => {
    const l = at({ a: [0, 0], b: [0, 100], c: [300, 0], d: [300, 100], e: [300, 200] }, 600, 300)
    const links = { needs: new Map([['e', ['a']]]), unlocks: new Map([['a', ['e']]]) }
    expect(neighbour('ArrowRight', 'a', l, links)).toBe('e') // what it unlocks, though c is level with it
    expect(neighbour('ArrowLeft', 'e', l, links)).toBe('a')
    expect(neighbour('ArrowRight', 'b', l, links)).toBe('d') // unlocks nothing here: the nearest that way
    expect(neighbour('ArrowDown', 'c', l, links)).toBe('d')
    expect(neighbour('ArrowUp', 'c', l, links)).toBe('c') // nothing above it
  })

  it('reach every topic', async () => {
    const g = many(17)
    g.edges.push({ from: 'l0', to: 'u16', level: 1 }, { from: 'l1', to: 'u3', level: 1 }) // links over a column
    const l = await layoutTopics(g, new Set(g.topics.map((t) => t.id)))
    const links = { needs: new Map<string, string[]>(), unlocks: new Map<string, string[]>() }
    for (const e of g.edges) {
      links.needs.set(e.to, [...(links.needs.get(e.to) ?? []), e.from])
      links.unlocks.set(e.from, [...(links.unlocks.get(e.from) ?? []), e.to])
    }
    const found = new Set(['r0'])
    for (const id of found) for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const) found.add(neighbour(key, id, l, links))
    expect(g.topics.filter((t) => !found.has(t.id)).map((t) => t.id)).toEqual([])
  })
})
