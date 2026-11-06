// Throwaway lab (Phase 0). The brain's geometry: two hemispheres, one lobe per track, topics placed
// by prerequisite layer (foundations deep, advanced near the surface). Pure, so it can move to
// src/brain/layout.ts once the look is chosen.

export type Track = { id: string; name: string; order: number; weight: number }
export type Topic = { id: string; name: string; track: string; order: number; target: number }
export type Edge = { from: string; to: string; level: number }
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

const CX = 0.36 // hemisphere centre, either side of the midline
const RX = 0.44
const RY = 0.62
const RZ = 0.95
export const LOBES_PER_SIDE = 9

// Lobe centres per hemisphere as (angle round from the front in the sagittal plane, angle out from the
// midline). Each lobe is the patch of surface nearest its centre, so a track lights a region, not a slice.
// Early tracks take the front and top, where the default view looks.
const SEEDS: [number, number][] = [
  [0.55, 0.55], [1.5, 0.42], [0.05, 1.05], [1.35, 1.15], [2.45, 0.55],
  [-0.55, 1.2], [2.75, 1.15], [-1.4, 1.3], [-2.4, 1.05],
]

function seedDir(i: number, side: number): Vec3 {
  const [a, phi] = SEEDS[i]
  return [side * Math.sin(phi), Math.cos(phi) * Math.sin(a), Math.cos(phi) * Math.cos(a)]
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

/** The point on hemisphere `side` (-1 left, +1 right) in unit direction `d` from its centre. The
 * shape is what reads as a brain from the side: a temporal lobe hanging below the lateral fissure,
 * a central sulcus over the crown, a raised frontal underside and an occipital lobe lifted clear of
 * the cerebellum. */
export function surface(d: Vec3, side: number): Vec3 {
  const [dx, dy, dz] = d
  const lateral = dx * side // > 0 on the outer face
  const outer = smooth(-0.1, 0.35, lateral)
  let k = 1 + gyri(d, side)
  // Lateral (Sylvian) fissure: from the front of the temporal lobe, running back and up.
  const fy = -0.3 + (0.5 - dz) * 0.5
  const along = smooth(-0.5, -0.25, dz) * (1 - smooth(0.45, 0.65, dz))
  k -= 0.11 * outer * along * Math.exp(-(((dy - fy) / 0.07) ** 2))
  // Central sulcus: over the crown, leaning back as it climbs.
  const cz = 0.12 - 0.22 * dy
  k -= 0.06 * outer * smooth(-0.1, 0.25, dy) * Math.exp(-(((dz - cz) / 0.05) ** 2))
  let x = dx * RX * k
  let y = dy * RY * k
  const z = dz * RZ * k
  if (lateral < 0) x *= 0.62 // flatter inner face, a narrow fissure between the halves
  if (dy < 0) {
    // Underside: raised at the front (over the eyes), deep under the temple, raised at the back.
    let low = 0.42 + 0.53 * smooth(0.72, 0.4, dz)
    low += (0.5 - low) * smooth(-0.2, -0.5, dz)
    low *= 0.72 + 0.28 * outer // the temporal lobe hangs on the outside
    y *= low
  } else y *= 1 + 0.08 * smooth(0.3, -0.3, dz) // highest behind the crown
  y *= 1 - 0.1 * Math.max(0, dz) // the frontal lobe tapers
  return [side * CX + x, y + 0.05, z]
}

/** Outward normal (unnormalised) of the cerebrum at a surface point, for rim light. */
export function cerebrumNormal(p: Vec3, side: number): Vec3 {
  return [(p[0] - side * CX) / (RX * RX), (p[1] - 0.05) / (RY * RY), p[2] / (RZ * RZ)]
}

const CB_C: Vec3 = [0.21, -0.5, -0.6]
const CB_R: Vec3 = [0.23, 0.18, 0.27]

/** The cerebellum, one half per side under the occipital lobe: its surface point and normal. */
export function cerebellum(d: Vec3, side: number): { p: Vec3; n: Vec3 } {
  const k = 1 + 0.025 * Math.sin(d[1] * 40) // fine horizontal folds (folia)
  const p: Vec3 = [side * CB_C[0] + d[0] * CB_R[0] * k, CB_C[1] + d[1] * CB_R[1] * k, CB_C[2] + d[2] * CB_R[2] * k]
  return { p, n: [d[0] / CB_R[0], d[1] / CB_R[1], d[2] / CB_R[2]] }
}

/** The brainstem: a tapering stalk from under the middle of the brain down into the neck. */
export function stem(t: number, a: number): { p: Vec3; n: Vec3 } {
  const r = 0.12 - 0.05 * t + 0.035 * Math.exp(-(((t - 0.18) / 0.1) ** 2)) // the pons bulges near the top
  const cy = -0.36 - 0.8 * t
  const cz = -0.2 - 0.18 * t
  return { p: [Math.cos(a) * r, cy, cz + Math.sin(a) * r], n: [Math.cos(a), 0, Math.sin(a)] }
}

/** Lobe index 0..8 for a direction from hemisphere `side`'s centre: the nearest lobe centre. */
export function lobeOf(d: Vec3, side: number): number {
  let best = 0
  let bestDot = -Infinity
  for (let i = 0; i < SEEDS.length; i++) {
    const s = seedDir(i, side)
    const dot = s[0] * d[0] + s[1] * d[1] + s[2] * d[2]
    if (dot > bestDot) {
      bestDot = dot
      best = i
    }
  }
  return best
}

/** Unit direction inside a lobe: a point in a cap round its centre (`u` radial, `v` round). */
export function lobeDirection(lobe: number, u: number, v: number, side: number): Vec3 {
  const s = seedDir(lobe, side)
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

export type Placed = { topic: Topic; pos: Vec3; side: number; lobe: number; depth: number; layer: number }
export type Brain = { placed: Placed[]; byId: Map<string, Placed>; lobeOfTrack: Map<string, { side: number; lobe: number }> }

/** Prerequisite layer of every topic: 0 with none, else one more than its deepest prerequisite. */
export function layers(topics: Topic[], edges: Edge[]): Map<string, number> {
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

/** Tracks in order take mirrored lobes, left then right, working round from the front. */
export function place(tracks: Track[], topics: Topic[], edges: Edge[]): Brain {
  const order = [...tracks].sort((a, b) => a.order - b.order)
  const lobeOfTrack = new Map<string, { side: number; lobe: number }>()
  order.forEach((t, i) => {
    // Alternate sides: neighbouring tracks face each other across the fissure, and learning
    // spreads over both halves instead of lighting one.
    lobeOfTrack.set(t.id, { side: i % 2 ? 1 : -1, lobe: Math.floor(i / 2) % LOBES_PER_SIDE })
  })
  const layer = layers(topics, edges)
  const span = new Map<string, [number, number]>()
  for (const t of topics) {
    const l = layer.get(t.id) ?? 0
    const [lo, hi] = span.get(t.track) ?? [Infinity, -Infinity]
    span.set(t.track, [Math.min(lo, l), Math.max(hi, l)])
  }
  // Each track's topics spread over its whole lobe on the outer face, just under the surface, so the
  // nodes together trace the brain. Best-candidate sampling keeps them apart: each topic, taken in a
  // fixed order, gets the candidate spot furthest from those already placed.
  const placed: Placed[] = []
  const byTrack = new Map<string, Topic[]>()
  for (const t of topics) byTrack.set(t.track, [...(byTrack.get(t.track) ?? []), t])
  for (const [track, list] of byTrack) {
    const home = lobeOfTrack.get(track) ?? { side: 1, lobe: 0 }
    const [lo, hi] = span.get(track) ?? [0, 0]
    const taken: Vec3[] = []
    for (const topic of [...list].sort((a, b) => hash(a.id, 4) - hash(b.id, 4))) {
      const rand = seeded(Math.floor(hash(topic.id, 5) * 2 ** 31))
      let best: Vec3 | null = null
      let bestGap = -1
      for (let tries = 0, found = 0; tries < 600 && found < 16; tries++) {
        const d = sphereDir(rand)
        if (lobeOf(d, home.side) !== home.lobe || d[0] * home.side < 0.05) continue
        found++
        const gap = taken.length ? Math.min(...taken.map((q) => 1 - (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]))) : 1
        if (gap > bestGap) {
          bestGap = gap
          best = d
        }
      }
      const d = best ?? lobeDirection(home.lobe, hash(topic.id, 1), hash(topic.id, 2), home.side)
      taken.push(d)
      const l = layer.get(topic.id) ?? 0
      const depth = hi > lo ? (l - lo) / (hi - lo) : 0.5
      const s = surface(d, home.side)
      const c: Vec3 = [home.side * CX, 0.05, 0]
      const r = 0.8 + 0.14 * depth + 0.03 * hash(topic.id, 3) // foundations a little deeper
      const pos: Vec3 = [c[0] + (s[0] - c[0]) * r, c[1] + (s[1] - c[1]) * r, c[2] + (s[2] - c[2]) * r]
      placed.push({ topic, pos, side: home.side, lobe: home.lobe, depth, layer: l })
    }
  }
  return { placed, byId: new Map(placed.map((p) => [p.topic.id, p])), lobeOfTrack }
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

export const HEMI_CENTRE = CX
