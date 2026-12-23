// Where the cortex folds. A brain's folds are all about as wide as each other, so they are drawn as waves of
// one length laid over the surface, a crease wherever a wave crosses zero. Each patch of surface has a wave of
// its own, and they are bent to agree with their neighbours. Beside the brain's great furrows (between the
// halves, over the temporal lobe, down from the crown) they are lined up with the furrow, so a fold runs along
// each side of it, as in a real brain. Pure (no three.js), so it is tested on its own.
import { BRAIN_CENTRE, cerebrum, cerebrumNormal, lateralAt, perlin, seeded, sphereDir, type Vec3 } from './layout'

/** A fold's width along the surface, crease to crease. */
export const FOLD = 0.106
/** How far a patch's wave reaches, and how far apart the patches are. */
const REACH = 2.3 * FOLD
const APART = 0.85 * FOLD
/** Where neighbouring waves cancel out, the fold sinks into a dimple rather than breaking up. */
const DIMPLE = 0.05

/** One side's waves: where each is, which way it runs (its phase gained per unit of distance), and its phase there. */
type Waves = { count: number; at: Float64Array; run: Float64Array; phase: Float64Array }

const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
/** The part of `v` that lies along the surface whose normal is `n`, as a direction. */
function along(v: Vec3, n: Vec3): Vec3 {
  const d = dot(v, n)
  const t: Vec3 = [v[0] - d * n[0], v[1] - d * n[1], v[2] - d * n[2]]
  const l = Math.hypot(...t) || 1
  return [t[0] / l, t[1] / l, t[2] / l]
}

/** The great furrow nearest direction `u`, `r` out from the centre: how far off it is (which side of it by the
 * sign), which way that distance grows, and how firmly the folds here follow it (0..1). The furrows are
 * layout.ts `fissures`. */
function furrow(u: Vec3, r: number, side: number): { off: number; way: Vec3; firm: number } {
  const [ux, uy, uz] = u
  const ax = Math.abs(ux)
  const near = (off: number) => 1 - smooth(0.9 * FOLD, 1.5 * FOLD, Math.abs(off))
  const middle = ax * r
  const open = 1 - smooth(-0.15, -0.45, uy) * (1 - smooth(0.55, 0.85, Math.abs(uz)))
  // (The lateral fissure's slope here, for the true distance from it.)
  const fall = (lateralAt(uz + 0.01) - lateralAt(uz - 0.01)) / 0.02
  const lateral = ((lateralAt(uz) - uy) * r) / Math.hypot(1, fall)
  const central = ((uz - 0.1 + 0.25 * uy) * r) / 1.03
  const all: [number, Vec3, number][] = [
    [middle, [side, 0, 0], open * near(middle)],
    [lateral, [0, -1, fall], smooth(0.3, 0.5, ax) * smooth(-0.55, -0.35, uz) * (1 - smooth(0.66, 0.8, uz)) * near(lateral)],
    [central, [0, 0.25, 1], smooth(0.1, 0.25, ax) * smooth(-0.02, 0.14, uy) * near(central)],
  ]
  const [off, way, firm] = all.reduce((a, b) => (b[2] > a[2] ? b : a))
  return { off, way, firm }
}

function makeWaves(side: number): Waves {
  const rand = seeded(side < 0 ? 101 : 211)
  const at: Vec3[] = []
  const run: Vec3[] = []
  const firm: number[] = []
  const held: number[] = [] // the phase a furrow asks for
  for (let tries = 0; tries < 5000; tries++) {
    const d = sphereDir(rand)
    const u: Vec3 = [side * Math.abs(d[0]), d[1], d[2]]
    const p = cerebrum(u, false)
    if (at.some((q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 < APART * APART)) continue
    const n = cerebrumNormal(u)
    const r = Math.hypot(p[0] - BRAIN_CENTRE[0], p[1] - BRAIN_CENTRE[1], p[2] - BRAIN_CENTRE[2])
    const f = furrow(u, r, side)
    // Folds mostly run front to back, so their waves run round from the crown to the underside; each wanders off
    // that, less where a furrow holds it.
    const round = along([side * u[1], -side * u[0], 0], n)
    const base = f.firm > 0.5 ? along(f.way, n) : round
    const wander = 2.3 * (1 - f.firm) * perlin(p[0] * 2.9 + side * 5.1, p[1] * 2.9 + 3.7, p[2] * 2.9)
    const across: Vec3 = [n[1] * base[2] - n[2] * base[1], n[2] * base[0] - n[0] * base[2], n[0] * base[1] - n[1] * base[0]]
    const c = Math.cos(wander)
    const s = Math.sin(wander)
    const k = (Math.PI / FOLD) * (1 + 0.22 * (1 - f.firm) * perlin(p[0] * 2.1, p[1] * 2.1 + side * 2.3, p[2] * 2.1 + 8.4))
    at.push(p)
    run.push([k * (base[0] * c + across[0] * s), k * (base[1] * c + across[1] * s), k * (base[2] * c + across[2] * s)])
    firm.push(f.firm)
    held.push(f.off * k)
  }
  // Bring each wave into step with its neighbours, working out from the furrows, then a few times over.
  const phase = new Float64Array(at.length)
  const set = new Uint8Array(at.length)
  const order = at.map((_, i) => i).sort((a, b) => firm[b] - firm[a])
  const step = (i: number) => {
    let re = 0
    let im = 0
    for (let j = 0; j < at.length; j++) {
      if (j === i || !set[j]) continue
      const dx = at[i][0] - at[j][0]
      const dy = at[i][1] - at[j][1]
      const dz = at[i][2] - at[j][2]
      const w = 1 - (dx * dx + dy * dy + dz * dz) / (REACH * REACH)
      if (w <= 0) continue
      const a = phase[j] + run[j][0] * dx + run[j][1] * dy + run[j][2] * dz
      re += w * w * Math.cos(a)
      im += w * w * Math.sin(a)
    }
    const l = Math.hypot(re, im) || 1
    const f = firm[i]
    phase[i] = Math.atan2(f * Math.sin(held[i]) + ((1 - f) * im) / l, f * Math.cos(held[i]) + ((1 - f) * re) / l)
    set[i] = 1
  }
  for (let round = 0; round < 7; round++) order.forEach(step)
  // The folds' edges waver a little.
  at.forEach((p, i) => (phase[i] += 1.5 * (1 - firm[i]) * perlin(p[0] * 5.3 + 1.7, p[1] * 5.3, p[2] * 5.3 + side * 4.4)))
  return { count: at.length, at: Float64Array.from(at.flat()), run: Float64Array.from(run.flat()), phase }
}

const WAVES = new Map<number, Waves>()
function wavesOf(side: number): Waves {
  const known = WAVES.get(side)
  if (known) return known
  const made = makeWaves(side)
  WAVES.set(side, made)
  return made
}

/** The fold value from what the waves near a point add up to: 0 along a crease, 1 or -1 along the top of a fold. */
const settle = (re: number, im: number, total: number, ux: number) =>
  (im / (Math.sqrt(re * re + im * im + (DIMPLE * total) ** 2) || 1)) * smooth(0, 0.02, Math.abs(ux))

/** The fold value at the surface point in direction `u`. */
export function foldAt(u: Vec3): number {
  const { count, at, run, phase } = wavesOf(u[0] < 0 ? -1 : 1)
  const p = cerebrum(u, false)
  let re = 0
  let im = 0
  let total = 0
  for (let i = 0; i < count; i++) {
    const dx = p[0] - at[i * 3]
    const dy = p[1] - at[i * 3 + 1]
    const dz = p[2] - at[i * 3 + 2]
    const w = 1 - (dx * dx + dy * dy + dz * dz) / (REACH * REACH)
    if (w <= 0) continue
    const a = phase[i] + run[i * 3] * dx + run[i * 3 + 1] * dy + run[i * 3 + 2] * dz
    re += w * w * Math.cos(a)
    im += w * w * Math.sin(a)
    total += w * w
  }
  return settle(re, im, total, u[0])
}

const TURN = 4096 // steps in a turn of the sine table
const SINE = Float32Array.from({ length: TURN * 1.25 }, (_, i) => Math.sin((i / TURN) * 2 * Math.PI))

/** `foldAt` over one face of the cortex's grid (cortex.ts), M points a side, `span` of them across the face's
 * right angle, starting one before its edge: each wave is added to the points near it, which is far quicker than
 * asking each point about every wave. `points` are the surface points. */
export function foldFace(face: [Vec3, Vec3, Vec3], M: number, span: number, points: Float64Array): Float64Array {
  const [axis, t1, t2] = face
  const re = new Float64Array(M * M)
  const im = new Float64Array(M * M)
  const total = new Float64Array(M * M)
  const [cx, cy, cz] = BRAIN_CENTRE
  const column = (angle: number) => ((angle / (Math.PI / 4) + 1) / 2) * span + 1
  for (const side of [-1, 1]) {
    const { count, at, run, phase } = wavesOf(side)
    for (let i = 0; i < count; i++) {
      const [px, py, pz] = [at[i * 3], at[i * 3 + 1], at[i * 3 + 2]]
      const r = Math.hypot(px - cx, py - cy, pz - cz)
      const v: Vec3 = [(px - cx) / r, (py - cy) / r, (pz - cz) / r]
      // The points it can reach lie within a cone round its direction: how far that spreads across the grid each way.
      const reach = Math.min(1, REACH / r)
      const across = (t: Vec3, other: Vec3): [number, number] => {
        const flat = Math.sqrt(Math.max(1e-9, 1 - dot(v, other) ** 2))
        if (reach >= flat) return [0, M - 1]
        const mid = Math.atan2(dot(v, t), dot(v, axis))
        const half = Math.asin(reach / flat)
        return [Math.max(0, Math.ceil(column(mid - half))), Math.min(M - 1, Math.floor(column(mid + half)))]
      }
      const [i0, i1] = across(t1, t2)
      const [j0, j1] = across(t2, t1)
      const [kx, ky, kz] = [run[i * 3], run[i * 3 + 1], run[i * 3 + 2]]
      const start = phase[i] / (2 * Math.PI) + 1000 // (kept above 0, so the table's index is)
      for (let j = j0; j <= j1; j++)
        for (let g = j * M + i0; g <= j * M + i1; g++) {
          const x = points[g * 3]
          if (x < 0 !== side < 0) continue
          const dx = x - px
          const dy = points[g * 3 + 1] - py
          const dz = points[g * 3 + 2] - pz
          const w = 1 - (dx * dx + dy * dy + dz * dz) / (REACH * REACH)
          if (w <= 0) continue
          const a = ((start + (kx * dx + ky * dy + kz * dz) / (2 * Math.PI)) * TURN) & (TURN - 1)
          const w2 = w * w
          re[g] += w2 * SINE[a + TURN / 4]
          im[g] += w2 * SINE[a]
          total[g] += w2
        }
    }
  }
  const fold = new Float64Array(M * M)
  for (let g = 0; g < M * M; g++) {
    const x = points[g * 3]
    const l = Math.hypot(x - cx, points[g * 3 + 1] - cy, points[g * 3 + 2] - cz)
    fold[g] = settle(re[g], im[g], total[g], (x - cx) / l)
  }
  return fold
}
