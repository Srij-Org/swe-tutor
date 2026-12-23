// The line between two topics, drawn for the one you pick or point at: its prerequisites and what it unlocks. It
// runs over the brain like a thread pulled tight, straight across every furrow and gap on its way, and lifts off
// a little more the farther it goes, so it passes out of sight round the far side. Pure (no three.js), so it is
// tested on its own.
import { BRAIN_CENTRE, cerebrum, type Vec3 } from './layout'

/** How many points either side a line's bends are eased over. */
const EASE = 5

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** The points of the line from the topic in direction `a` to the one in direction `b`: `steps` of them, the
 * first and last on the surface. */
export function fibre(a: Vec3, b: Vec3, steps = 64): Vec3[] {
  const C = BRAIN_CENTRE
  const last = steps - 1
  const angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b))))
  // (Two topics facing exactly opposite ways have no shortest way round: go over the top.)
  const over = Math.sin(angle) < 1e-3 && angle > 1 ? 1 : 0
  const bow = (i: number) => Math.sin((i / last) * Math.PI)
  const ways = Array.from({ length: steps }, (_, i): Vec3 => {
    const t = i / last
    const [p, q] = Math.sin(angle) < 1e-3 ? [1 - t, t] : [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)]
    const d: Vec3 = [p * a[0] + q * b[0], p * a[1] + q * b[1] + over * bow(i), p * a[2] + q * b[2]]
    const l = Math.hypot(...d) || 1
    return [d[0] / l, d[1] / l, d[2] / l]
  })
  // How far out the surface is each way. They all lie in one plane, with the brain's centre: seen flat on, the
  // thread pulled tight is the surface's outline with every hollow in it cut across.
  const surface = ways.map((u) => {
    const s = cerebrum(u, false)
    return Math.hypot(s[0] - C[0], s[1] - C[1], s[2] - C[2])
  })
  const flat = ways.map((u, i): [number, number] => {
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(ways[0], u))))
    return [surface[i] * Math.cos(turn), surface[i] * Math.sin(turn)]
  })
  const cross = (p: [number, number], q: [number, number]) => p[0] * q[1] - p[1] * q[0]
  const along = (i: number, j: number): [number, number] => [flat[j][0] - flat[i][0], flat[j][1] - flat[i][1]]
  const touches: number[] = [] // where the thread rests on the surface
  for (let i = 0; i < steps; i++) {
    while (touches.length > 1 && cross(along(touches.at(-2)!, touches.at(-1)!), along(touches.at(-1)!, i)) <= 0) touches.pop()
    touches.push(i)
  }
  const taut = [...surface]
  for (let n = 1; n < touches.length; n++)
    for (let i = touches[n - 1] + 1; i < touches[n]; i++) {
      const chord = along(touches[n - 1], touches[n])
      const reach = (cross(flat[touches[n - 1]], chord) / cross(flat[i], chord)) * surface[i]
      if (reach > surface[i]) taut[i] = reach
    }
  // Its bends eased (past an end, by as much the other way, so the ends stay put), it lifts off as it goes. Where
  // easing sank it into the surface, a smooth bump raises it clear.
  const evened = (r: number[]) =>
    r.map((_, i) => {
      let sum = 0
      for (let j = i - EASE; j <= i + EASE; j++) sum += j < 0 ? 2 * r[0] - r[-j] : j > last ? 2 * r[last] - r[2 * last - j] : r[j]
      return sum / (2 * EASE + 1)
    })
  const lifted = evened(evened(taut)).map((r, i) => r + (0.01 + 0.03 * Math.min(1, angle / 1.4)) * bow(i))
  return ways.map((u, i) => {
    let bump = 0
    for (let j = Math.max(1, i - EASE); j <= Math.min(last - 1, i + EASE); j++) {
      const reach = Math.min(EASE, i < j ? j : last - j)
      if (Math.abs(i - j) < reach) bump = Math.max(bump, (surface[j] - lifted[j]) * Math.cos((((i - j) / reach) * Math.PI) / 2) ** 2)
    }
    const r = lifted[i] + bump
    return [C[0] + u[0] * r, C[1] + u[1] * r, C[2] + u[2] * r]
  })
}
