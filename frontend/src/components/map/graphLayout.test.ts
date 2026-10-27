import { describe, expect, it } from 'vitest'
import type { GraphData, GraphTopic } from '../../api'
import { layoutGraph, NODE_W, reach, roundedPath, visibleTopics } from './graphLayout'

const topic = (id: string, track: string, state: GraphTopic['state'], edge = 0): GraphTopic => ({
  id, name: id, track_id: track, state, edge, target: 3, order: 0, added_on: null, added_from: null,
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

describe('visibleTopics', () => {
  it('shows everything for all tracks', () => {
    expect(visibleTopics(G, 'all').ids.size).toBe(5)
  })
  it('shows your progress and what it unlocks next, faintly', () => {
    const { ids, ghosts } = visibleTopics(G, 'mine')
    expect([...ids].sort()).toEqual(['a', 'b', 'c', 'd'])
    expect([...ghosts].sort()).toEqual(['c', 'd'])
  })
  it('shows a track with the prerequisites it pulls in', () => {
    const { ids, ghosts } = visibleTopics(G, 'maths')
    expect([...ids].sort()).toEqual(['b', 'd', 'e'])
    expect([...ghosts]).toEqual(['b'])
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

describe('roundedPath', () => {
  it('draws a route with rounded corners', () => {
    const d = roundedPath([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }])
    expect(d.startsWith('M 0 0')).toBe(true)
    expect(d).toContain('Q 50 0')
    expect(d.endsWith('L 50 40')).toBe(true)
  })
  it('handles a straight line and nothing', () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe('M 0 0 L 10 0')
    expect(roundedPath([])).toBe('')
  })
})

describe('layoutGraph', () => {
  it('places every topic left to right and routes every link', async () => {
    const { pos, routes } = await layoutGraph(G, 'all')
    expect(pos.size).toBe(5)
    expect(pos.get('b')!.x).toBeGreaterThan(pos.get('a')!.x + NODE_W - 1) // prerequisites come first
    expect(pos.get('c')!.x).toBeGreaterThan(pos.get('b')!.x)
    expect(routes.size).toBe(3)
    for (const points of routes.values()) expect(points.length).toBeGreaterThanOrEqual(2)
  })
})
