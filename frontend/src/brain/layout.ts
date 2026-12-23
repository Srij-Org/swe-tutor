// The ember brain's geometry: one cerebrum, its two hemispheres pressed together across a narrow
// fissure, one lobe per track, and every topic placed just under the surface of its track's lobe, so
// the topics together trace the brain. Pure (no three.js), so it is tested on its own.
import { sharedRegion } from './regions'

export type BrainTrackRef = { id: string; order: number }
export type BrainTopicRef = { id: string; track_id: string }
export type BrainEdgeRef = { from: string; to: string; level: number }
export type Vec3 = [number, number, number]

/** 0..1 from a string, stable across runs (positions must not move when topics are added). */
export function hash(s: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

// Proportions of an adult brain: about 167 mm long, 140 mm wide and 93 mm high.
/** The middle of the cerebrum, between the hemispheres. */
export const BRAIN_CENTRE: Vec3 = [0, 0.05, 0]
const HALF_L = 0.95 // front to back
const HALF_W = 0.8 // side to side, at the widest (over the parietal lobes)
const CROWN = 0.6 // the crown above the centre (the temporal lobes hang about 0.5 below it)
const BOX = 2.4 // a superellipse: fuller than an ellipsoid, with a broad dome and steep sides, as a brain has
export const LOBES_PER_SIDE = 9

// Lobe centres per hemisphere as (angle round from the front in the sagittal plane, angle out from the
// midline). Each lobe is the patch of surface nearest its centre, so a track lights a region, not a slice.
// Early tracks take the front and top, where the default view looks.
const SEEDS: [number, number][] = [
  [0.55, 0.55], [1.5, 0.42], [0.05, 1.05], [1.35, 1.15], [2.45, 0.55],
  [-0.55, 1.2], [2.75, 1.15], [-1.4, 1.3], [-2.4, 1.05],
]
/** The lobes' centres on the right half (mirrored on the left). */
const LOBES: Vec3[] = SEEDS.map(([a, phi]) => [Math.sin(phi), Math.cos(phi) * Math.sin(a), Math.cos(phi) * Math.cos(a)])

const SPREAD = new Map<number, Vec3[]>()

/** The centres of `n` lobes that share a half between them: with fewer than nine, the first `n` move apart until
 * each has about as much of it as the others, so a subject with few tracks still covers the whole brain. */
export function lobes(n: number): Vec3[] {
  if (n >= LOBES_PER_SIDE) return LOBES
  const known = SPREAD.get(n)
  if (known) return known
  // The half, as points spread evenly over its surface.
  const rand = seeded(41)
  const half: Vec3[] = []
  while (half.length < 1200) {
    const d = sphereDir(rand)
    d[0] = Math.abs(d[0])
    const s = cerebrum(d, false)
    if (rand() < (s[0] - BRAIN_CENTRE[0]) ** 2 + (s[1] - BRAIN_CENTRE[1]) ** 2 + (s[2] - BRAIN_CENTRE[2]) ** 2) half.push(d)
  }
  let centres = LOBES.slice(0, Math.max(1, n))
  for (let round = 0; round < 40; round++) {
    const sum: Vec3[] = centres.map(() => [0, 0, 0])
    for (const d of half) {
      const c = sum[nearest(d, 1, centres)]
      for (let k = 0; k < 3; k++) c[k] += d[k]
    }
    centres = sum.map(norm)
  }
  SPREAD.set(n, centres)
  return centres
}

/** The nearest of some lobe centres to a direction on half `side`. */
function nearest(d: Vec3, side: number, centres: Vec3[]): number {
  let best = 0
  let bestDot = -Infinity
  centres.forEach((s, i) => {
    const near = side * s[0] * d[0] + s[1] * d[1] + s[2] * d[2]
    if (near > bestDot) {
      bestDot = near
      best = i
    }
  })
  return best
}

// Improved Perlin noise (3D). Its zero contours meander like the folds of a brain.
const PERM = (() => {
  const r = seeded(1337)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    ;[p[i], p[j]] = [p[j], p[i]]
  }
  return [...p, ...p]
})()
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const grad = (h: number, x: number, y: number, z: number) => {
  const u = h < 8 ? x : y
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z
  return (h & 1 ? -u : u) + (h & 2 ? -v : v)
}
export function perlin(x: number, y: number, z: number): number {
  const X = Math.floor(x) & 255
  const Y = Math.floor(y) & 255
  const Z = Math.floor(z) & 255
  x -= Math.floor(x)
  y -= Math.floor(y)
  z -= Math.floor(z)
  const u = fade(x)
  const v = fade(y)
  const w = fade(z)
  const A = PERM[X] + Y
  const AA = PERM[A] + Z
  const AB = PERM[A + 1] + Z
  const B = PERM[X + 1] + Y
  const BA = PERM[B] + Z
  const BB = PERM[B + 1] + Z
  return lerp(
    lerp(lerp(grad(PERM[AA] & 15, x, y, z), grad(PERM[BA] & 15, x - 1, y, z), u), lerp(grad(PERM[AB] & 15, x, y - 1, z), grad(PERM[BB] & 15, x - 1, y - 1, z), u), v),
    lerp(lerp(grad(PERM[AA + 1] & 15, x, y, z - 1), grad(PERM[BA + 1] & 15, x - 1, y, z - 1), u), lerp(grad(PERM[AB + 1] & 15, x, y - 1, z - 1), grad(PERM[BB + 1] & 15, x - 1, y - 1, z - 1), u), v),
    w,
  )
}

/** Fold height at a direction: ridges (gyri) above zero, furrows (sulci) below. The lookup point is
 * swirled by a slower noise first (domain warping), which stretches the folds into long meanders. */
export function gyri(d: Vec3, side: number): number {
  const o = side * 7.3
  const w = 0.32
  const qx = d[0] + w * perlin(d[0] * 1.8 + o, d[1] * 1.8, d[2] * 1.8)
  const qy = d[1] + w * perlin(d[0] * 1.8 + 5.2, d[1] * 1.8 + o, d[2] * 1.8)
  const qz = d[2] + w * perlin(d[0] * 1.8 + 9.1, d[1] * 1.8, d[2] * 1.8 + o)
  return 0.04 * perlin(qx * 6.8 + o, qy * 6.8, qz * 6.8) + 0.006 * perlin(d[0] * 15 + o, d[1] * 15 + 3.1, d[2] * 15)
}

const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}

/** The point on the cerebrum in unit direction `u` from its centre: one surface for both hemispheres.
 * From above it is an egg, narrowest at the frontal poles and widest over the parietal lobes; from the
 * side a dome, highest just behind the middle, with the temporal lobes hanging lowest beneath the
 * lateral fissure, the frontal lobes' underside raised over the eyes, the middle of the underside raised
 * where the brainstem joins, and the occipital lobes lifted over the cerebellum. A narrow longitudinal
 * fissure parts the hemispheres over the top and down the front and back (underneath, in the middle,
 * they are joined). Without `withGyri`, the same shape without its folds. */
export function cerebrum(u: Vec3, withGyri = true): Vec3 {
  const [ux, uy, uz] = u
  const side = ux < 0 ? -1 : 1
  const ax = Math.abs(ux)
  const h = Math.hypot(ux, uz) || 1e-6
  const sz = uz / h // seen from above: 1 toward the front, -1 toward the back
  // (Seen-from-above angles only where a direction leans to the side; straight up or down they are
  // undefined, so the crown and the underside go by the direction itself.)
  const w = HALF_W * (1 - 0.17 * smooth(0.1, 0.95, sz) - 0.08 * smooth(-0.5, -1, sz))
  const up = CROWN * (1 + 0.05 * Math.exp(-(((uz + 0.15) / 0.45) ** 2)) - 0.14 * smooth(0.25, 0.85, uz))
  // Underneath, by how far forward a direction comes out (for each unit it goes down): the temporal lobes hang
  // lowest at the sides, blunt in front and rising slowly behind; the frontal lobes' underside is the highest.
  const ahead = uz / Math.max(0.05, -uy)
  const temporal = smooth(0.26, 0.52, ax) * smooth(1.75, 0.7, ahead) * smooth(-2.4, -0.5, ahead)
  const down = 0.31 - 0.07 * smooth(0.6, 1.3, ahead) + 0.21 * temporal
  const r = (Math.abs(ux / w) ** BOX + Math.abs(uy / (uy >= 0 ? up : down)) ** BOX + Math.abs(uz / HALF_L) ** BOX) ** (-1 / BOX)
  const f = fissures(u)
  const k = 1 + (withGyri ? gyri(u, side) : 0) - 0.075 * f.longitudinal - 0.09 * f.lateral - 0.045 * f.central
  return [BRAIN_CENTRE[0] + ux * r * k, BRAIN_CENTRE[1] + uy * r * k, BRAIN_CENTRE[2] + uz * r * k]
}

/** How high the lateral fissure runs at `uz` (both parts of a direction): level with the middle at the back,
 * falling steeply round the tip of the temporal lobe. */
export const lateralAt = (uz: number) => -0.16 + (0.4 - uz) * 0.32 - 0.05 * Math.log(1 + Math.exp((uz - 0.36) / 0.05))

/** How deep each of the cerebrum's great furrows cuts at direction `u` (0 none, 1 its floor). */
export function fissures(u: Vec3): { longitudinal: number; lateral: number; central: number } {
  const [ux, uy, uz] = u
  const ax = Math.abs(ux)
  const sz = uz / (Math.hypot(ux, uz) || 1e-6)
  // Longitudinal: between the hemispheres, open over the top and at the front and back; underneath, in
  // the middle, they are joined.
  const open = 1 - smooth(-0.15, -0.55, uy) * (1 - smooth(0.55, 0.85, Math.abs(sz)))
  // Lateral (Sylvian): from the notch under the frontal lobe, round the front of the temporal lobe, running
  // back and up the side.
  const fy = lateralAt(uz)
  const along = smooth(-0.45, -0.2, uz) * (1 - smooth(0.62, 0.78, uz))
  // Central sulcus: over the crown from the lateral fissure to the midline, leaning back as it climbs.
  const cz = 0.1 - 0.25 * uy
  return {
    longitudinal: open * Math.exp(-((ax / 0.04) ** 2)),
    lateral: smooth(0.35, 0.75, ax) * along * Math.exp(-(((uy - fy) / 0.06) ** 2)),
    central: smooth(0.06, 0.25, ax) * smooth(-0.05, 0.25, uy) * Math.exp(-(((uz - cz) / 0.045) ** 2)),
  }
}

/** The point on hemisphere `side` (-1 left, +1 right) in direction `d`: the cerebrum on that side. */
export function surface(d: Vec3, side: number): Vec3 {
  return cerebrum([side * Math.abs(d[0]), d[1], d[2]])
}

/** Outward normal of the cerebrum's overall shape (folds left out) at direction `u`, for edge light. */
export function cerebrumNormal(u: Vec3): Vec3 {
  const e = 0.02
  const t1 = norm(cross(u, Math.abs(u[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]))
  const t2 = cross(u, t1)
  const p = cerebrum(u, false)
  const a = cerebrum(norm([u[0] + t1[0] * e, u[1] + t1[1] * e, u[2] + t1[2] * e]), false)
  const b = cerebrum(norm([u[0] + t2[0] * e, u[1] + t2[1] * e, u[2] + t2[2] * e]), false)
  const n = norm(cross([a[0] - p[0], a[1] - p[1], a[2] - p[2]], [b[0] - p[0], b[1] - p[1], b[2] - p[2]]))
  const out = (p[0] - BRAIN_CENTRE[0]) * n[0] + (p[1] - BRAIN_CENTRE[1]) * n[1] + (p[2] - BRAIN_CENTRE[2]) * n[2]
  return out < 0 ? [-n[0], -n[1], -n[2]] : n
}

/** Where a line of sight (from a point, along a unit direction) first meets the brain, as a direction from its
 * middle; null if it misses. */
export function struck(from: Vec3, way: Vec3): Vec3 | null {
  const C = BRAIN_CENTRE
  const o: Vec3 = [from[0] - C[0], from[1] - C[1], from[2] - C[2]]
  // Step through the ball the whole brain fits in, until inside the brain.
  const b = dot(o, way)
  const chord = b * b - dot(o, o) + 1.1 ** 2
  if (chord < 0) return null
  const end = Math.sqrt(chord) - b
  for (let t = Math.max(0, -Math.sqrt(chord) - b); t < end; t += 0.01) {
    const u = norm([o[0] + way[0] * t, o[1] + way[1] * t, o[2] + way[2] * t])
    const s = cerebrum(u, false)
    if (Math.hypot(o[0] + way[0] * t, o[1] + way[1] * t, o[2] + way[2] * t) <= Math.hypot(s[0] - C[0], s[1] - C[1], s[2] - C[2])) return u
  }
  return null
}

/** The lobe a direction falls in, on half `side` of a brain with `count` lobes a side. */
export const lobeOf = (d: Vec3, side: number, count = LOBES_PER_SIDE): number => nearest(d, side, lobes(count))

/** Unit direction inside a lobe: a point in a cap round its centre (`u` radial, `v` round). */
function lobeDirection(lobe: number, u: number, v: number, side: number, count: number): Vec3 {
  const [x, y, z] = lobes(count)[lobe]
  const s: Vec3 = [side * x, y, z]
  const up: Vec3 = Math.abs(s[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]
  const t1 = norm(cross(s, up))
  const t2 = cross(s, t1)
  const r = 0.4 * Math.sqrt(u)
  const t = v * Math.PI * 2
  const c = Math.cos(r)
  const k = Math.sin(r)
  return norm([
    s[0] * c + (t1[0] * Math.cos(t) + t2[0] * Math.sin(t)) * k,
    s[1] * c + (t1[1] * Math.cos(t) + t2[1] * Math.sin(t)) * k,
    s[2] * c + (t1[2] * Math.cos(t) + t2[2] * Math.sin(t)) * k,
  ])
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** A topic in the brain: `dir` is the direction it was placed along (which decides its lobe), `pos` the point. */
export type Placed = { id: string; track: string; dir: Vec3; pos: Vec3; side: number; lobe: number; depth: number; layer: number }
export type Lobe = { side: number; lobe: number }
/** `lobeAt` is the lobe a direction falls in: a brain with few tracks has fewer, larger ones. */
export type Brain = { placed: Placed[]; byId: Map<string, Placed>; lobeOfTrack: Map<string, Lobe>; lobeAt: (d: Vec3) => Lobe }
/** A lobe's name, to compare lobes by. */
export const lobeKey = (l: Lobe) => `${l.side}:${l.lobe}`

/** Prerequisite layer of every topic: 0 with none, else one more than its deepest prerequisite. */
export function layers(topics: BrainTopicRef[], edges: BrainEdgeRef[]): Map<string, number> {
  const pre = new Map<string, string[]>()
  for (const e of edges) pre.set(e.to, [...(pre.get(e.to) ?? []), e.from])
  const memo = new Map<string, number>()
  const visit = (id: string, seen: Set<string>): number => {
    const known = memo.get(id)
    if (known !== undefined) return known
    if (seen.has(id)) return 0
    seen.add(id)
    const ps = (pre.get(id) ?? []).filter((p) => p !== id)
    const l = ps.length ? 1 + Math.max(...ps.map((p) => visit(p, seen))) : 0
    memo.set(id, l)
    return l
  }
  for (const t of topics) visit(t.id, new Set())
  return memo
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Where a topic sits by its id alone: a repeatable spot on the outer face of its lobe. */
function home(id: string, side: number, lobe: number, count: number, cluster?: string): Vec3 {
  const rand = seeded(Math.floor(hash(id, 5) * 2 ** 31))
  if (cluster) {
    // A track sharing a lobe (a codebase, interview technique, machine learning) gathers round a spot of its own in it.
    const anchor = lobeDirection(lobe, 0.15 + 0.7 * hash(cluster, 1), hash(cluster, 2), side, count)
    for (let tries = 0; tries < 200; tries++) {
      const r = sphereDir(rand)
      const d = norm([anchor[0] + 0.18 * r[0], anchor[1] + 0.18 * r[1], anchor[2] + 0.18 * r[2]])
      if (lobeOf(d, side, count) === lobe && d[0] * side >= OFF_MIDLINE) return d
    }
    return anchor
  }
  for (let tries = 0; tries < 800; tries++) {
    const d = sphereDir(rand)
    if (lobeOf(d, side, count) === lobe && d[0] * side >= OFF_MIDLINE) return d
  }
  return lobeDirection(lobe, hash(id, 1), hash(id, 2), side, count)
}

const MIN_GAP = 0.22 // radians: closer than this, two topics of a lobe push apart
const SPARSE = 0.85 // in a brain with few, large lobes, up to this share of the way to being spread evenly over them
const OFF_MIDLINE = 0.15 // topics keep this far round from the fissure, so none sits in it
const PUSH_ROUNDS = 24

/** Tracks in order take mirrored lobes, left then right, working round from the front. Each topic
 * starts at a spot from its id alone, then topics of a lobe that sit too close push apart a little
 * (staying in their lobe), so the embers stay distinct; adding a topic only nudges its neighbours.
 * Foundations sit a little deeper than what builds on them. */
export function place(tracks: BrainTrackRef[], topics: BrainTopicRef[], edges: BrainEdgeRef[]): Brain {
  const order = [...tracks].sort((a, b) => a.order - b.order)
  const lobeOfTrack = new Map<string, Lobe>()
  const own = order.filter((t) => !sharedRegion(t.id))
  // How many lobes each half has: nine, or as many as there are tracks to take them.
  const count = (side: number) => Math.min(LOBES_PER_SIDE, Math.max(1, side < 0 ? Math.ceil(own.length / 2) : Math.floor(own.length / 2)))
  own.forEach((t, i) => {
    // Alternate sides: neighbouring tracks face each other across the fissure, and learning
    // spreads over both halves instead of lighting one.
    const side = i % 2 ? 1 : -1
    lobeOfTrack.set(t.id, { side, lobe: Math.floor(i / 2) % count(side) })
  })
  // Codebases you study, interview technique and machine learning share the lobe of the track they belong with.
  for (const t of order) {
    const shared = sharedRegion(t.id)
    if (shared) lobeOfTrack.set(t.id, lobeOfTrack.get(shared) ?? { side: 1, lobe: count(1) - 1 })
  }
  const layer = layers(topics, edges)
  const span = new Map<string, [number, number]>()
  for (const t of topics) {
    const l = layer.get(t.id) ?? 0
    const [lo, hi] = span.get(t.track_id) ?? [Infinity, -Infinity]
    span.set(t.track_id, [Math.min(lo, l), Math.max(hi, l)])
  }
  // Topics that share a lobe push apart together (only shared regions hold more than one track).
  const byLobe = new Map<string, BrainTopicRef[]>()
  for (const t of topics) {
    const key = lobeKey(lobeOfTrack.get(t.track_id) ?? { side: 1, lobe: 0 })
    byLobe.set(key, [...(byLobe.get(key) ?? []), t])
  }

  const placed: Placed[] = []
  for (const list of byLobe.values()) {
    const { side, lobe } = lobeOfTrack.get(list[0].track_id) ?? { side: 1, lobe: 0 }
    const n = count(side)
    // (Half a sphere is 2π; a lobe has an nth of it, shared between its topics.)
    const room = n < LOBES_PER_SIDE ? Math.max(MIN_GAP, SPARSE * Math.sqrt((2 * Math.PI) / n / list.length)) : MIN_GAP
    const sorted = [...list].sort((a, b) => (a.id < b.id ? -1 : 1))
    const dirs = sorted.map((t) => home(t.id, side, lobe, n, sharedRegion(t.track_id) ? t.track_id : undefined))
    for (let round = 0; round < PUSH_ROUNDS; round++)
      dirs.forEach((d, i) => {
        const push: Vec3 = [0, 0, 0]
        dirs.forEach((q, j) => {
          if (i === j) return
          const gap = Math.acos(Math.min(1, Math.max(-1, dot(d, q))))
          if (gap >= room) return
          // Away from the neighbour by as much as they overlap, however close they start (two that
          // land on the same spot part along a repeatable sideways direction).
          let away: Vec3 = [d[0] - q[0], d[1] - q[1], d[2] - q[2]]
          if (Math.hypot(...away) < 1e-4) away = cross(d, i < j ? [0, 1, 0] : [0, -1, 0])
          away = norm(away)
          for (let c = 0; c < 3; c++) push[c] += away[c] * (room - gap)
        })
        // Step out of the crowd; at the lobe's edge, take as much of the step as stays inside.
        for (const k of [0.5, 0.25, 0.1]) {
          const moved = norm([d[0] + push[0] * k, d[1] + push[1] * k, d[2] + push[2] * k])
          if (lobeOf(moved, side, n) === lobe && moved[0] * side >= OFF_MIDLINE) {
            dirs[i] = moved
            break
          }
        }
      })
    sorted.forEach((t, i) => {
      const track = t.track_id
      const [lo, hi] = span.get(track) ?? [0, 0]
      const l = layer.get(t.id) ?? 0
      const depth = hi > lo ? (l - lo) / (hi - lo) : 0.5
      const s = surface(dirs[i], side)
      const c = BRAIN_CENTRE
      const r = 0.84 + 0.11 * depth + 0.03 * hash(t.id, 3)
      const pos: Vec3 = [c[0] + (s[0] - c[0]) * r, c[1] + (s[1] - c[1]) * r, c[2] + (s[2] - c[2]) * r]
      placed.push({ id: t.id, track, dir: dirs[i], pos, side, lobe, depth, layer: l })
    })
  }
  const lobeAt = (d: Vec3): Lobe => {
    const side = d[0] < 0 ? -1 : 1
    return { side, lobe: lobeOf(d, side, count(side)) }
  }
  return { placed, byId: new Map(placed.map((p) => [p.id, p])), lobeOfTrack, lobeAt }
}

/** Random-but-repeatable unit vector. */
export function sphereDir(rand: () => number): Vec3 {
  const u = rand() * 2 - 1
  const a = rand() * Math.PI * 2
  const s = Math.sqrt(1 - u * u)
  return [s * Math.cos(a), u, s * Math.sin(a)]
}

export function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

