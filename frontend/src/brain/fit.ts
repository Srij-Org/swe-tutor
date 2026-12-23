// Where the brain goes in the part of the window a page leaves it, how large, and how it gets there. Pure (no
// three.js), so it is tested on its own.
import { cerebrum, seeded, sphereDir, type Vec3 } from './layout'

/** A part of the window, in CSS px. */
export type Room = { left: number; top: number; right: number; bottom: number }
/** A view of the brain: where it is seen from, what that is aimed at, where on the window the aim lands (CSS px), and
 * how much it is enlarged. */
export type View = { eye: Vec3; look: Vec3; x: number; y: number; zoom: number }

/** The camera's angle of view from top to bottom, in degrees. */
export const ANGLE = 32
/** How far off the brain is looked at from in the space a page leaves it. It fills that by being enlarged, not brought
 * nearer, so its shape is the same at any size. */
export const AWAY = 4.4
/** A length of 1 at a distance of 1, in window heights. */
const SCALE = 0.5 / Math.tan((ANGLE / 360) * Math.PI)

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** Where points of the brain land on a window `H` px high, seen in this view. */
export function projector({ eye, look, x, y, zoom }: View, H: number): (p: Vec3) => { x: number; y: number } {
  const ahead = unit(minus(look, eye))
  const right = unit(cross(ahead, [0, 1, 0]))
  const up = cross(right, ahead)
  return (p) => {
    const v = minus(p, eye)
    const k = (H * SCALE * zoom) / dot(v, ahead)
    return { x: x + dot(v, right) * k, y: y - dot(v, up) * k }
  }
}

let surface: Vec3[] | null = null

/** The part of the window the brain covers in a view. */
export function outline(view: View, H: number): Room {
  const rand = seeded(17)
  surface ??= Array.from({ length: 2000 }, () => cerebrum(sphereDir(rand), false))
  const at = projector(view, H)
  const r: Room = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const p of surface) {
    const { x, y } = at(p)
    r.left = Math.min(r.left, x)
    r.right = Math.max(r.right, x)
    r.top = Math.min(r.top, y)
    r.bottom = Math.max(r.bottom, y)
  }
  return r
}

/** Where to look at the brain from to see it from direction `from`. */
export function eyeFrom(from: Vec3, look: Vec3, away = AWAY): Vec3 {
  const way = unit(from)
  return [look[0] + way[0] * away, look[1] + way[1] * away, look[2] + way[2] * away]
}

/** The brain seen from direction `from`, as large as fits in `room` and in the middle of it. */
export function fitIn(room: Room, H: number, from: Vec3, look: Vec3): View {
  const view: View = { eye: eyeFrom(from, look), look, x: 0, y: 0, zoom: 1 }
  const o = outline(view, H)
  const zoom = Math.max(0.01, Math.min((room.right - room.left) / (o.right - o.left), (room.bottom - room.top) / (o.bottom - o.top)))
  return {
    ...view,
    zoom,
    x: (room.left + room.right - zoom * (o.left + o.right)) / 2,
    y: (room.top + room.bottom - zoom * (o.top + o.bottom)) / 2,
  }
}

/** The way from one place round the brain to another, `t` of the way along (0..1), both measured from what is
 * looked at: round it, never through it, and nearer or farther at an even pace. */
export function swing(from: Vec3, to: Vec3, t: number): Vec3 {
  const [a, b] = [from, to].map((v) => {
    const r = Math.hypot(...v) || 1e-6
    return { r, round: Math.atan2(v[0], v[2]), up: Math.asin(v[1] / r) }
  })
  let turn = b.round - a.round
  if (turn > Math.PI) turn -= 2 * Math.PI
  if (turn < -Math.PI) turn += 2 * Math.PI
  const round = a.round + turn * t
  const up = a.up + (b.up - a.up) * t
  const r = a.r * (b.r / a.r) ** t
  return [r * Math.cos(up) * Math.sin(round), r * Math.sin(up), r * Math.cos(up) * Math.cos(round)]
}
