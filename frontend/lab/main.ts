// The lab: the app's own brain (src/brain/scene) on the real curriculum, with a made-up learner and no server behind
// it, to look at it in each look, state and place, to compare a change to it with how it was, and to time a frame.
//
// The address sets where it opens, so a state can be linked to:
//   /lab.html?look=molten&layers=licks,depth&learned=60&view=map&theme=ash&boot=0

import './lab.css'
import type { Room } from '../src/brain/fit'
import { framingFor } from '../src/brain/framing'
import { place } from '../src/brain/layout'
import { BrainScene, type Framing, type Look } from '../src/brain/scene'
import data from './curriculum.json'
import { LEARNED, fakeLearner, heatOf, letTimePass, review, type Edge, type Topic, type Track } from './state'

const SURFACES = ['instrument', 'molten'] as const
const LAYERS = ['licks', 'depth', 'atmosphere'] as const
const BOOT_MS = 1700 // (as BrainStage has it)

const tracks = data.tracks as Track[]
const topics = data.topics as Topic[]
const edges = (data.edges as Edge[]).filter((e) => e.from !== e.to)
const brain = place(tracks, topics.map((t) => ({ id: t.id, track_id: t.track })), edges)
const nameOf = new Map(topics.map((t) => [t.id, t.name]))

const root = document.documentElement
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const buttons = (group: string) => document.querySelectorAll<HTMLButtonElement>(`[data-group="${group}"] button`)
const canvas = $<HTMLCanvasElement>('stage')

// ------------------------------------------------------------------ where it opens

const query = new URLSearchParams(location.search)
const wanted = new Set((query.get('layers') ?? LAYERS.join(',')).split(','))
const look: Look = {
  surface: SURFACES.find((s) => s === query.get('look')) ?? 'molten',
  licks: wanted.has('licks'),
  depth: wanted.has('depth'),
  atmosphere: wanted.has('atmosphere'),
}
if (query.get('theme') === 'ash') root.dataset.theme = 'light'
let learned = query.has('learned') ? Math.min(1, Math.max(0, Number(query.get('learned')) / 100)) : LEARNED
let states = fakeLearner(tracks, topics, edges, learned)
/** What the session just finished taught (the first few topics ready to start). */
let taught: string[] = []

const side = (room: Room, facing?: string[]): Framing => ({ mode: 'side', room, facing })
/** Its places in the app, at this window's size: between Today's rail and its plan (BrainRoom), free to turn on the
 * Map, in the corner of other pages, and above a session's recap. */
const PLACES: Record<string, () => Framing> = {
  today: () => side({ left: 192, top: 88, right: innerWidth - 552, bottom: innerHeight - 312 }),
  map: () => ({ mode: 'orbit' }),
  corner: () => framingFor('/plan', innerWidth, innerHeight).framing,
  end: () => side({ left: innerWidth * 0.2, top: 64, right: innerWidth * 0.8, bottom: 64 + innerHeight * 0.38 }, taught),
}
let view = query.get('view') ?? 'today'
if (!(view in PLACES)) view = 'today'

// ------------------------------------------------------------------ the brain

/** A scene in the look chosen now. A look is fixed for a scene's life, so changing it makes a new one. */
function make(): BrainScene {
  const t0 = performance.now()
  const s = new BrainScene(canvas, brain, states, edges, look)
  $('cost').textContent = `built in ${Math.round(performance.now() - t0)} ms`
  s.live = !root.hasAttribute('data-calm')
  s.onIdle = (still) => ($('render').textContent = still ? 'still frame' : 'live')
  ;(window as unknown as { __scene: BrainScene }).__scene = s
  return s
}
let scene = make()

function rebuild() {
  const from = scene.camera.position.clone()
  scene.dispose()
  scene = make()
  scene.setFraming(PLACES[view]())
  if (view === 'map') scene.camera.position.copy(from) // the same side of it, to compare
  showLook()
}

/** One frame's cost in ms: drawn several times over, each waited on until the GPU has finished it. */
function measure() {
  const gl = scene.renderer.getContext()
  const px = new Uint8Array(4)
  const times: number[] = []
  for (let i = 0; i < 9; i++) {
    const t0 = performance.now()
    scene.render()
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    times.push(performance.now() - t0)
  }
  const ms = times.slice(3).sort((a, b) => a - b)[3] // past the first few (shaders compile on first use)
  $('cost').textContent = `${ms.toFixed(1)} ms a frame at ${canvas.width} x ${canvas.height}`
}

// ------------------------------------------------------------------ the Map's pointer

const tip = $('tip')
let downAt = { x: 0, y: 0 }
canvas.addEventListener('pointerdown', (e) => (downAt = { x: e.clientX, y: e.clientY }))
canvas.addEventListener('click', (e) => {
  if (view !== 'map' || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return
  const id = scene.pick(e.clientX, e.clientY)
  const chain = scene.select(id)
  scene.focus(id ? chain : null)
  if (id) scene.flyTo(id)
})
canvas.addEventListener('pointermove', (e) => {
  if (view !== 'map') return void (tip.hidden = true)
  scene.reveal(e.buttons ? null : scene.regionAt(e.clientX, e.clientY))
  const id = scene.pick(e.clientX, e.clientY)
  canvas.style.cursor = id ? 'pointer' : 'grab'
  tip.hidden = !id
  if (!id) return
  tip.textContent = nameOf.get(id)!
  tip.style.left = `${e.clientX}px`
  tip.style.top = `${e.clientY}px`
})

// ------------------------------------------------------------------ places and moments

function setView(v: string) {
  view = v
  tip.hidden = true
  scene.select(null)
  scene.focus(null)
  canvas.style.opacity = v === 'corner' ? String(framingFor('/plan', innerWidth, innerHeight).opacity) : ''
  buttons('view').forEach((b) => b.classList.toggle('on', b.dataset.v === v))
  if (v === 'end') sessionEnd()
  else scene.setFraming(PLACES[v]())
}

/** As IgniteBrain has it: it gathers as it turns to what was learned, then those topics flare one after another. */
function sessionEnd() {
  const next = [...states.values()].filter((s) => s.state === 'frontier').slice(0, 3)
  for (const s of next) Object.assign(s, { edge: 1, recall: 0.97, state: 'learning', heat: heatOf(1, 0.97, false) })
  taught = next.map((s) => s.id)
  scene.setHeats(states, 0)
  scene.setFraming(PLACES.end(), 900)
  scene.ignite(taught, 900, 1600)
  scene.boot(900)
}

addEventListener('resize', () => scene.setFraming(PLACES[view](), 0))

// ------------------------------------------------------------------ controls

function showLook() {
  const ash = root.dataset.theme === 'light'
  buttons('look').forEach((b) => b.classList.toggle('on', b.dataset.v === (ash ? 'instrument' : look.surface)))
  buttons('layer').forEach((b) => b.classList.toggle('on', !ash && look[b.dataset.v as (typeof LAYERS)[number]]))
  $('theme').textContent = `theme: ${ash ? 'ash' : 'ember'}`
  $('learned-pct').textContent = `${Math.round(learned * 100)}%`
}

buttons('view').forEach((b) => (b.onclick = () => setView(b.dataset.v!)))
buttons('look').forEach((b) => (b.onclick = () => {
  look.surface = b.dataset.v as Look['surface']
  rebuild()
}))
buttons('layer').forEach((b) => (b.onclick = () => {
  const layer = b.dataset.v as (typeof LAYERS)[number]
  look[layer] = !look[layer]
  rebuild()
}))
const slider = $<HTMLInputElement>('learned-level')
slider.value = String(Math.round(learned * 100))
slider.oninput = () => {
  learned = Number(slider.value) / 100
  states = fakeLearner(tracks, topics, edges, learned)
  scene.setHeats(states)
  showLook()
}
$('weeks').onclick = () => {
  letTimePass(states)
  scene.setHeats(states)
}
$('reviews').onclick = () => {
  review(states)
  scene.setHeats(states)
}
$('reboot').onclick = () => scene.boot(BOOT_MS)
$('calm').onclick = () => {
  const calm = root.toggleAttribute('data-calm') // (what motionAllowed reads)
  scene.live = !calm
  $('calm').textContent = `fewer animations: ${calm ? 'on' : 'off'}`
  scene.wake()
}
$('theme').onclick = () => {
  if (root.dataset.theme === 'light') delete root.dataset.theme
  else root.dataset.theme = 'light'
  rebuild()
}
$('measure').onclick = measure
$('fold').onclick = () => ($('fold').textContent = `lab controls · ${$('lab').classList.toggle('min') ? 'show' : 'hide'}`)

showLook()
setView(view)
if (query.get('boot') !== '0' && view !== 'end') scene.boot(BOOT_MS)
