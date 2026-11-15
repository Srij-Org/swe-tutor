// The cortex as a solid surface, for the brain's fire looks (crust.ts): the cerebrum with its folds
// raised as pillows that meet in creases, and where the learner's heat falls on it. The creases are
// where `gyri()` crosses zero, so they follow the folds the rest of the brain already has. Pure (no
// three.js), so it is tested on its own.
import { BRAIN_CENTRE, cerebrum, fissures, gyri, type Vec3 } from './layout'

/** `gyri()` in fold units: 0 along a crease, `PILLOW` and above on the flat top of a fold. */
const FOLD_UNIT = 15
/** Folds are flat on top from this fold value up. */
export const PILLOW = 0.2
/** How far a crease sits below the tops of the folds either side of it. */
export const RELIEF = 0.0225
/** One crease point in this many is kept as a place a flame can stand. */
const SEAM_STEP = 3

const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}

/** The fold value in direction `u`. Each hemisphere has folds of its own; along the midline they
 * fade into one crease, so the two halves meet without a jump. */
export function foldAt(u: Vec3): number {
  return FOLD_UNIT * gyri(u, u[0] < 0 ? -1 : 1) * smooth(0, 0.03, Math.abs(u[0]))
}

/** How high a fold stands at fold value `f`: 0 in the crease, 1 on top. */
export const pillow = (f: number) => smooth(0, PILLOW, Math.abs(f))

export type Cortex = {
  /** The surface, every crease pressed in (x, y, z per vertex). */
  position: Float32Array
  /** The overall shape's outward normal at each vertex: folds left out (the shader adds them from `grad`). */
  normal: Float32Array
  /** Which way along the surface the fold value climbs, and how fast (per unit of distance). */
  grad: Float32Array
  /** Signed fold value at each vertex: 0 along a crease. */
  fold: Float32Array
  /** How deep the great fissures cut at each vertex (0 none, 1 their floor). */
  rift: Float32Array
  index: Uint32Array
  /** Points along the creases, each with the outward normal there (x, y, z, nx, ny, nz). */
  seams: Float32Array
}

// A cube blown up into the brain: six square grids, so vertices are spread evenly and nothing pinches
// at a pole. Each face is its axis and two edges, ordered so that edge one x edge two points outward.
const FACES: [Vec3, Vec3, Vec3][] = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
]

const MESHES = new Map<number, Cortex>()

/** The cortex as a mesh of 6 (n + 1)^2 vertices. Built once for each `n`. */
export function cortexMesh(n = 180): Cortex {
  const known = MESHES.get(n)
  if (known) return known
  const C = BRAIN_CENTRE
  const V = (n + 1) * (n + 1)
  const position = new Float32Array(6 * V * 3)
  const normal = new Float32Array(6 * V * 3)
  const grad = new Float32Array(6 * V * 3)
  const fold = new Float32Array(6 * V)
  const rift = new Float32Array(6 * V)
  const index = new Uint32Array(6 * n * n * 6)
  const seams: number[] = []
  // Each face's grid, with one more row all round (from the faces beside it), so slopes at its edge
  // are measured the same way as inside and the faces join without a seam.
  const M = n + 3
  const base = new Float64Array(M * M * 3) // the shape without its folds
  const f = new Float64Array(M * M)
  const at = (i: number) => Math.tan((((i - 1) / n) * 2 - 1) * (Math.PI / 4))
  let crossings = 0
  let tri = 0

  FACES.forEach(([axis, t1, t2], face) => {
    for (let j = 0; j < M; j++) {
      const b = at(j)
      for (let i = 0; i < M; i++) {
        const a = at(i)
        const x = axis[0] + a * t1[0] + b * t2[0]
        const y = axis[1] + a * t1[1] + b * t2[1]
        const z = axis[2] + a * t1[2] + b * t2[2]
        const l = Math.hypot(x, y, z)
        const u: Vec3 = [x / l, y / l, z / l]
        const k = j * M + i
        base.set(cerebrum(u, false), k * 3)
        f[k] = foldAt(u)
      }
    }
    const nrm: Vec3 = [0, 0, 0]
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++) {
        const k = (j + 1) * M + (i + 1)
        const v = face * V + j * (n + 1) + i
        const px = base[k * 3]
        const py = base[k * 3 + 1]
        const pz = base[k * 3 + 2]
        // Along the grid each way, across the vertex.
        const ax = base[(k + 1) * 3] - base[(k - 1) * 3]
        const ay = base[(k + 1) * 3 + 1] - base[(k - 1) * 3 + 1]
        const az = base[(k + 1) * 3 + 2] - base[(k - 1) * 3 + 2]
        const bx = base[(k + M) * 3] - base[(k - M) * 3]
        const by = base[(k + M) * 3 + 1] - base[(k - M) * 3 + 1]
        const bz = base[(k + M) * 3 + 2] - base[(k - M) * 3 + 2]
        let nx = ay * bz - az * by
        let ny = az * bx - ax * bz
        let nz = ax * by - ay * bx
        const nl = Math.hypot(nx, ny, nz) || 1
        nx /= nl
        ny /= nl
        nz /= nl
        // The slope of the fold value along the surface: the vector in the surface whose dot with
        // each grid step is the change in fold value over that step.
        const da = f[k + 1] - f[k - 1]
        const db = f[k + M] - f[k - M]
        const r1x = by * nz - bz * ny
        const r1y = bz * nx - bx * nz
        const r1z = bx * ny - by * nx
        const r2x = ny * az - nz * ay
        const r2y = nz * ax - nx * az
        const r2z = nx * ay - ny * ax
        const det = ax * r1x + ay * r1y + az * r1z || 1e-12
        grad[v * 3] = (da * r1x + db * r2x) / det
        grad[v * 3 + 1] = (da * r1y + db * r2y) / det
        grad[v * 3 + 2] = (da * r1z + db * r2z) / det
        normal[v * 3] = nrm[0] = nx
        normal[v * 3 + 1] = nrm[1] = ny
        normal[v * 3 + 2] = nrm[2] = nz

        // Out from the centre, the way the shape itself is measured: creases press in along it.
        const reach = Math.hypot(px - C[0], py - C[1], pz - C[2])
        const ux = (px - C[0]) / reach
        const uy = (py - C[1]) / reach
        const uz = (pz - C[2]) / reach
        const press = RELIEF * (1 - pillow(f[k]))
        position[v * 3] = px - ux * press
        position[v * 3 + 1] = py - uy * press
        position[v * 3 + 2] = pz - uz * press
        fold[v] = f[k]
        const great = fissures([ux, uy, uz])
        rift[v] = Math.max(great.longitudinal, great.lateral, 0.6 * great.central)

        // Where the fold value changes sign toward the next vertex, a crease crosses: keep some.
        for (const next of [k + 1, k + M]) {
          const off = next === k + 1 ? i === n : j === n
          if (off || f[k] * f[next] >= 0 || crossings++ % SEAM_STEP) continue
          const t = f[k] / (f[k] - f[next])
          const sx = px + (base[next * 3] - px) * t
          const sy = py + (base[next * 3 + 1] - py) * t
          const sz = pz + (base[next * 3 + 2] - pz) * t
          const sr = Math.hypot(sx - C[0], sy - C[1], sz - C[2])
          const k2 = 1 - RELIEF / sr
          seams.push(C[0] + (sx - C[0]) * k2, C[1] + (sy - C[1]) * k2, C[2] + (sz - C[2]) * k2, nrm[0], nrm[1], nrm[2])
        }
        if (i < n && j < n) {
          index[tri++] = v
          index[tri++] = v + 1
          index[tri++] = v + n + 1
          index[tri++] = v + 1
          index[tri++] = v + n + 2
          index[tri++] = v + n + 1
        }
      }
  })
  const mesh: Cortex = { position, normal, grad, fold, rift, index, seams: Float32Array.from(seams) }
  MESHES.set(n, mesh)
  return mesh
}

// ------------------------------------------------------------------ heat

/** Where the learner's heat falls on the cortex: a small map over every direction from the brain's
 * centre and, for each of its texels, the topics near enough to warm it and by how much. */
export type HeatField = {
  width: number
  height: number
  /** Texel `k`'s entries are `start[k]` up to `start[k + 1]`. */
  start: Uint32Array
  topic: Uint16Array
  /** How much of the topic's heat reaches the texel. */
  warm: Float32Array
  /** The topic's share of what is close by (for what is cooling there). */
  near: Float32Array
  /** Each row's share of the whole sphere (rows near the poles cover less). */
  rowArea: Float32Array
}

const NEAR = 40 // a topic warms about ten degrees round itself
const WIDE = 7 // and, faintly, its whole region
const NEAR_FLOOR = 0.25 // far from every topic the cortex stays cold
const WIDE_FLOOR = 2
const NEAR_SHARE = 0.6
const GAIN = 2.4 // a region learned about half way already reads hot

/** The direction a texel of the map looks along. The crust's shader reads the map the same way:
 * across by the angle round from the front, down by the angle from straight up. */
export function texelDir(i: number, j: number, width: number, height: number): Vec3 {
  const phi = ((i + 0.5) / width - 0.5) * Math.PI * 2
  const theta = ((j + 0.5) / height) * Math.PI
  return [Math.sin(theta) * Math.sin(phi), Math.cos(theta), Math.sin(theta) * Math.cos(phi)]
}

/** The texel that direction `u` falls in. */
export function texelAt(field: { width: number; height: number }, u: Vec3): number {
  const i = Math.floor((Math.atan2(u[0], u[2]) / (Math.PI * 2) + 0.5) * field.width) % field.width
  const j = Math.min(field.height - 1, Math.floor((Math.acos(Math.max(-1, Math.min(1, u[1]))) / Math.PI) * field.height))
  return j * field.width + i
}

const FIELDS = new WeakMap<object, HeatField>()

/** The heat map for these topics (each warms its own hemisphere only), worked out once for a brain. */
export function heatField(topics: { dir: Vec3; side: number }[], width = 96, height = 48): HeatField {
  const known = FIELDS.get(topics)
  if (known && known.width === width && known.height === height) return known
  const start = new Uint32Array(width * height + 1)
  const topic: number[] = []
  const warm: number[] = []
  const near: number[] = []
  const w1 = new Float64Array(topics.length)
  const w2 = new Float64Array(topics.length)
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const u = texelDir(i, j, width, height)
      const side = u[0] < 0 ? -1 : 1
      let s1 = 0
      let s2 = 0
      topics.forEach((t, n) => {
        const d = t.side === side ? u[0] * t.dir[0] + u[1] * t.dir[1] + u[2] * t.dir[2] : -1
        s1 += w1[n] = d > 0.5 ? Math.exp(NEAR * (d - 1)) : 0
        s2 += w2[n] = d > 0 ? Math.exp(WIDE * (d - 1)) : 0
      })
      for (let n = 0; n < topics.length; n++) {
        const close = w1[n] / (s1 + NEAR_FLOOR)
        const share = NEAR_SHARE * close + ((1 - NEAR_SHARE) * w2[n]) / (s2 + WIDE_FLOOR)
        if (share < 1e-3) continue
        topic.push(n)
        warm.push(share)
        near.push(close)
      }
      start[j * width + i + 1] = topic.length
    }
  const rowArea = Float32Array.from({ length: height }, (_, j) => Math.sin(((j + 0.5) / height) * Math.PI))
  const field = { width, height, start, topic: Uint16Array.from(topic), warm: Float32Array.from(warm), near: Float32Array.from(near), rowArea }
  FIELDS.set(topics, field)
  return field
}

/** Write the map for these topic heats into `out` (RGBA bytes: heat, how much of what is known there
 * is cooling, 0, 255). Returns the mean heat over the whole cortex, 0..1. */
export function fillHeat(field: HeatField, heat: ArrayLike<number>, cooling: ArrayLike<number | boolean>, out: Uint8Array): number {
  const { width, height, start, topic, warm, near, rowArea } = field
  const full = Math.tanh(GAIN)
  let sum = 0
  let area = 0
  for (let k = 0; k < width * height; k++) {
    let h = 0
    let lit = 0
    let cool = 0
    for (let e = start[k]; e < start[k + 1]; e++) {
      const x = heat[topic[e]]
      if (!(x > 0)) continue
      h += warm[e] * x
      lit += near[e]
      if (cooling[topic[e]]) cool += near[e]
    }
    // Quick to warm, slow to saturate: a little learning shows, and more still reads as more.
    const level = Math.min(1, Math.tanh(GAIN * h) / full)
    out[k * 4] = Math.round(255 * level)
    out[k * 4 + 1] = lit > 1e-4 ? Math.round((255 * cool) / lit) : 0
    out[k * 4 + 2] = 0
    out[k * 4 + 3] = 255
    const a = rowArea[Math.floor(k / width)]
    sum += level * a
    area += a
  }
  return area ? sum / area : 0
}
