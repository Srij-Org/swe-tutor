// Throwaway lab. The app's own renderer (src/brain/scene) on the real curriculum, with a made-up
// learner and no server behind it, to compare the brain's looks: Instrument (the app today), Molten
// (chosen), each layer on or off. Around it, the Today compositions, the map, the corner other pages keep it
// in, the menu, the boot checklist and the session-end ignite.
//
// The address sets where it opens, so a state can be linked to:
//   /lab.html?look=molten&layers=licks,depth&learned=60&view=map&theme=ash&boot=0

import './lab.css'
import { ORBIT, bootTimes, framingFor } from '../src/brain/framing'
import { place } from '../src/brain/layout'
import { BrainScene, lobeAnchor, type Framing, type Look } from '../src/brain/scene'
import data from './curriculum.json'
import { LEARNED, fakeLearner, heatOf, letTimePass, review, type Edge, type Topic, type Track } from './state'

const RAMP = ['#3a322e', '#5c1d10', '#a3290f', '#e8501c', '#ff8a2b', '#ffc56e', '#fff1dc']
const SURFACES = ['instrument', 'molten'] as const
const LAYERS = ['licks', 'depth', 'atmosphere'] as const

const tracks = data.tracks as Track[]
const topics = data.topics as Topic[]
const edges = (data.edges as Edge[]).filter((e) => e.from !== e.to)
const brain = place(tracks, topics.map((t) => ({ id: t.id, track_id: t.track })), edges)
const topicById = new Map(topics.map((t) => [t.id, t]))
const trackById = new Map(tracks.map((t) => [t.id, t]))

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`)
const body = document.body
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
if (query.get('theme') === 'ash') document.documentElement.dataset.theme = 'light'
let learned = query.has('learned') ? Math.min(1, Math.max(0, Number(query.get('learned')) / 100)) : LEARNED
let states = fakeLearner(tracks, topics, edges, learned)
let calm = matchMedia('(prefers-reduced-motion: reduce)').matches

const FRAMES: Record<string, Framing> = {
  a: { mode: 'side', centreX: 0.28, distance: 5.4, tilt: 0 },
  b: { mode: 'side', centreX: 0.35, distance: 4.4, tilt: 0 },
  c: { mode: 'side', centreX: 0.27, distance: 6.0, tilt: 0 },
  complete: { mode: 'side', centreX: 0.5, centreY: 0.38, distance: 5.2, tilt: 0 },
  map: ORBIT,
  corner: framingFor('/plan', innerWidth).framing,
}
let view = query.get('view') ?? 'a'
if (!(view in FRAMES)) view = 'a'

// ------------------------------------------------------------------ the brain

/** A scene in the look chosen now. A look is fixed for a scene's life, so changing it makes a new one. */
function make(): BrainScene {
  const t0 = performance.now()
  const s = new BrainScene(canvas, brain, states, edges, look)
  $('cost').textContent = `built in ${Math.round(performance.now() - t0)} ms`
  s.live = !calm
  s.addFrameListener(follow)
  s.onIdle = (still) => ($('render').textContent = still ? 'still frame' : 'live')
  ;(window as unknown as { __scene: BrainScene }).__scene = s
  return s
}
let scene = make()

function rebuild() {
  const from = scene.camera.position.clone()
  scene.dispose()
  scene = make()
  selected = null
  $('card').hidden = true
  scene.setFraming(FRAMES[view], false)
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

// ------------------------------------------------------------------ numbers

function summary() {
  const all = [...states.values()]
  return {
    lit: all.filter((s) => s.edge > 0).length,
    cooling: all.filter((s) => s.cooling).length,
    frontier: all.filter((s) => s.state === 'frontier'),
  }
}

function renderToday() {
  const s = summary()
  $('lit').innerHTML = `${s.lit}<span>/ ${topics.length}</span>`
  $('cooling').textContent = String(s.cooling)
  $('frontier-n').textContent = String(s.frontier.length)
  $('launch-meta').textContent = `About 30 minutes: ${s.cooling} reviews and 2 new topics`
  const coolest = [...tracks]
    .map((t) => {
      const ts = [...states.values()].filter((x) => topicById.get(x.id)?.track === t.id && x.edge > 0)
      return { t, n: ts.length, r: ts.reduce((a, x) => a + x.recall, 0) / Math.max(1, ts.length) }
    })
    .filter((x) => x.n >= 3)
    .sort((a, b) => a.r - b.r)
  const cold = coolest[0]?.t.name ?? 'nothing'
  const warm = coolest.at(-1)?.t.name ?? 'nothing'
  $('sub').textContent = `4 levels learned this week. ${warm} is holding; ${cold} is cooling.`
  $('frontier').innerHTML = s.frontier
    .sort((a, b) => (trackById.get(topicById.get(a.id)!.track)!.order - trackById.get(topicById.get(b.id)!.track)!.order))
    .slice(0, 5)
    .map((f) => {
      const t = topicById.get(f.id)!
      const dots = Array.from({ length: t.target }, (_, i) => `<i class="${i < f.edge ? 'on' : ''}"></i>`).join('')
      return `<li><span class="name">${esc(t.name)}</span><span class="lv">${dots}</span><span class="track mono">${esc(trackById.get(t.track)!.name.toLowerCase())}</span></li>`
    })
    .join('')
  $('regions').innerHTML = [...tracks]
    .sort((a, b) => a.order - b.order)
    .map((t) => {
      const ts = topics.filter((x) => x.track === t.id)
      const lit = ts.filter((x) => (states.get(x.id)?.edge ?? 0) > 0).length
      const heat = ts.reduce((a, x) => a + (states.get(x.id)?.heat ?? 0), 0) / ts.length
      const col = RAMP[Math.min(6, Math.round(heat * 6 * 1.6))]
      return `<button data-track="${t.id}"><span>${esc(t.name)}</span><span class="heatbar"><i style="width:${Math.round((lit / ts.length) * 100)}%;background:${col}"></i></span><span class="mono">${lit}/${ts.length}</span></button>`
    })
    .join('')
}

const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
$('week').innerHTML = DAYS.map((d, i) => {
  const m = [42, 0, 31, 55, 18, 0, 0][i]
  const h = Math.min(1, m / 60)
  const col = m ? RAMP[Math.min(6, 2 + Math.round(h * 4))] : 'transparent'
  return `<div class="mono">${d}<i style="background:${col};opacity:${m ? 0.35 + h * 0.65 : 1}"></i></div>`
}).join('')

const pages = ['Today', 'Map', 'Library', 'Projects', 'Progress', 'Stats', 'Settings']
$('pages').innerHTML = pages
  .map((p, i) => `<button data-page="${p}"><span class="mono">${i + 1}</span><span class="display">${p}</span></button>`)
  .join('')

function tick() {
  const now = new Date()
  const hm = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  $('clock').textContent = hm
  $('win-time').textContent = `${hm} · recall live`
  $('date').textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).toLowerCase()
}
tick()
setInterval(tick, 10000)

// ------------------------------------------------------------------ lobe labels and the map card

const labels = $('labels')
labels.style.display = 'none'
labels.innerHTML = tracks
  .map((t) => {
    const ts = topics.filter((x) => x.track === t.id)
    return `<span class="lobe mono" data-track="${t.id}">${esc(t.id)} <b data-lit></b>/${ts.length}</span>`
  })
  .join('')
const anchors = new Map(tracks.map((t) => [t.id, lobeAnchor(brain, t.id)]))
let selected: string | null = null

/** After every frame: keep the lobe labels and the map's card beside what they point at. */
function follow() {
  const showLabels = view === 'c' // (the app's Map has none)
  labels.style.display = showLabels ? '' : 'none'
  if (showLabels) {
    for (const el of labels.children as HTMLCollectionOf<HTMLElement>) {
      const id = el.dataset.track!
      const a = anchors.get(id)!
      const p = scene.toScreen(a.pos, a.centre)
      el.style.left = `${p.x}px`
      el.style.top = `${p.y}px`
      el.classList.toggle('back', !p.front)
      el.classList.toggle('gone', !p.front)
      const lit = topics.filter((x) => x.track === id && (states.get(x.id)?.edge ?? 0) > 0).length
      ;(el.querySelector('[data-lit]') as HTMLElement).textContent = String(lit)
    }
  }
  const card = $('card')
  if (selected && view === 'map') {
    const p = scene.toScreen(brain.byId.get(selected)!.pos)
    const x = Math.min(innerWidth - 300, p.x + 28)
    card.style.left = `${x}px`
    card.style.top = `${Math.max(90, Math.min(innerHeight - 260, p.y - 60))}px`
  }
}

function showCard(id: string) {
  const t = topicById.get(id)!
  const s = states.get(id)!
  const missing = edges
    .filter((e) => e.to === id && (states.get(e.from)?.edge ?? 0) < e.level)
    .map((e) => `${esc(topicById.get(e.from)?.name ?? e.from)} to level ${e.level}`)
  const status = s.edge > 0 ? `level ${s.edge} of ${s.target}` : s.state === 'frontier' ? 'ready to start' : 'not started'
  $('card').innerHTML = `
    <span class="mono" style="color:var(--muted)">${esc(trackById.get(t.track)!.name.toLowerCase())}</span>
    <span class="display">${esc(t.name)}</span>
    <div class="row mono"><span>${status}</span><span>${s.edge > 0 ? `recall ${Math.round(s.recall * 100)}%` : ''}</span></div>
    ${s.edge > 0 ? `<div class="bar"><i style="width:${Math.round(s.heat * 100)}%"></i></div>` : ''}
    ${s.cooling ? `<span class="mono" style="color:var(--heat-4)">cooling, due for review</span>` : ''}
    ${missing.length ? `<span class="need">Needs ${missing.slice(0, 2).join(', ')}${missing.length > 2 ? ` and ${missing.length - 2} more` : ''}</span>` : ''}
    <div class="actions"><button class="btn primary">${s.edge > 0 ? 'Practise' : 'Study'}</button><button class="btn">Open topic</button></div>`
  $('card').hidden = false
}

let downAt = { x: 0, y: 0 }
canvas.addEventListener('pointerdown', (e) => (downAt = { x: e.clientX, y: e.clientY }))
canvas.addEventListener('click', (e) => {
  if (view !== 'map' || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return
  const id = scene.pick(e.clientX, e.clientY)
  selected = id
  scene.focus(id ? scene.select(id) : (scene.select(null), null))
  if (id) {
    scene.flyTo(id)
    showCard(id)
  } else $('card').hidden = true
})
canvas.addEventListener('pointermove', (e) => {
  const tip = $('tip')
  if (view !== 'map') return void (tip.hidden = true)
  scene.reveal(e.buttons ? null : scene.regionAt(e.clientX, e.clientY))
  const id = scene.pick(e.clientX, e.clientY)
  canvas.style.cursor = id ? 'pointer' : 'grab'
  tip.hidden = !id || id === selected
  if (id) {
    tip.textContent = topicById.get(id)!.name
    tip.style.left = `${e.clientX}px`
    tip.style.top = `${e.clientY}px`
  }
})

// ------------------------------------------------------------------ views

function deselect() {
  selected = null
  scene.select(null)
  scene.focus(null)
  $('card').hidden = true
}

function setView(v: string, animate = !calm) {
  closeMenu()
  view = v
  const today = v === 'a' || v === 'b' || v === 'c'
  canvas.style.opacity = v === 'corner' ? String(framingFor('/plan', innerWidth).opacity) : ''
  body.dataset.view = today ? 'today' : v
  if (today) body.dataset.comp = v
  deselect()
  $('tip').hidden = true
  scene.setFraming(FRAMES[v], animate)
  document.querySelectorAll<HTMLButtonElement>('[data-group="view"] button').forEach((b) => b.classList.toggle('on', b.dataset.v === v))
  if (v === 'complete') sessionEnd()
}

function sessionEnd() {
  const pick = [...states.values()].filter((s) => s.state === 'frontier').slice(0, 3)
  for (const s of pick) {
    s.edge = 1
    s.recall = 0.97
    s.state = 'learning'
    s.heat = heatOf(1, 0.97, false)
  }
  $('learned').innerHTML = pick.map((s) => `<span>${esc(topicById.get(s.id)!.name)} · level 1</span>`).join('')
  renderToday()
  scene.applyHeat()
  if (calm) return
  setTimeout(() => scene.ignite(pick.map((s) => s.id)), 700)
}

function openMenu() {
  body.classList.add('menu-open')
}
function closeMenu() {
  body.classList.remove('menu-open')
}

$('menu-btn').onclick = () => (body.classList.contains('menu-open') ? closeMenu() : openMenu())
$('pages').onclick = (e) => {
  const p = (e.target as HTMLElement).closest<HTMLElement>('[data-page]')?.dataset.page
  if (p === 'Map') setView('map')
  else if (p === 'Today') setView(body.dataset.comp ?? 'a')
}
$('regions').onclick = (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-track]')?.dataset.track
  if (!id) return
  setView('map')
  const first = topics.filter((t) => t.track === id).sort((a, b) => (states.get(b.id)!.heat - states.get(a.id)!.heat))[0]
  if (first) setTimeout(() => {
    selected = first.id
    scene.focus(scene.select(first.id))
    scene.flyTo(first.id)
    showCard(first.id)
  }, calm ? 0 : 900)
}

addEventListener('keydown', (e) => {
  if (body.classList.contains('booting') || (e.target as HTMLElement).tagName === 'INPUT') return
  if (e.key === 'm' || e.key === 'M') body.classList.contains('menu-open') ? closeMenu() : openMenu()
  else if (e.key === 'Escape') {
    if (body.classList.contains('menu-open')) closeMenu()
    else if (selected) deselect()
  } else if (body.classList.contains('menu-open') && /^[1-7]$/.test(e.key)) {
    const p = pages[Number(e.key) - 1]
    if (p === 'Map') setView('map')
    else if (p === 'Today') setView(body.dataset.comp ?? 'a')
  }
})

// ------------------------------------------------------------------ boot

let booting = false
function boot() {
  const s = summary()
  const lines: [string, string, string, string][] = [
    ['cortex', `mapping ${topics.length} topics into ${tracks.length} lobes`, 'ok', 'ok'],
    ['wiring', `${edges.length} prerequisites`, 'ok', 'ok'],
    ['recall', `${s.lit} topics lit`, 'ok', 'ok'],
    ['cooling', `${s.cooling} due for review`, 'warm', 'warm'],
    ['frontier', `${s.frontier.length} ready to start`, 'ok', 'ok'],
    ['vault', 'synced 2 min ago', 'ok', 'ok'],
    ['budget', '$3.20 of $20 this month', 'ok', 'ok'],
  ]
  $('boot-list').innerHTML = lines
    .map(([k, v, r, c]) => `<div class="line"><span>${k}</span><b>${v}</b><span class="${c}">${r}</span></div>`)
    .join('')
  const boot = $('boot')
  boot.classList.remove('gone')
  body.classList.add('booting')
  setView(view === 'complete' ? 'a' : view)
  booting = true
  const finish = () => {
    if (!booting) return
    booting = false
    boot.classList.add('gone')
    body.classList.remove('booting')
  }
  if (calm) return finish()
  const els = [...$('boot-list').children]
  const at = bootTimes(lines.map(([k]) => k))
  const t0 = performance.now()
  const step = () => {
    if (!booting) return
    const k = Math.min(1, (performance.now() - t0) / 2000)
    els.forEach((el, i) => el.classList.toggle('on', k > at[i]))
    $('boot-fill').style.width = `${k * 100}%`
    $('boot-pct').textContent = `${Math.round(k * 100)}%`
    if (k < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
  scene.boot(1900, () => setTimeout(finish, 250))
  const skip = () => {
    scene.skipBoot()
    finish()
    removeEventListener('keydown', skip, true)
    removeEventListener('pointerdown', skip, true)
  }
  addEventListener('keydown', skip, true)
  addEventListener('pointerdown', skip, true)
}

// ------------------------------------------------------------------ lab controls

/** The learner changed (time passed, reviews done, the slider moved): show it everywhere. */
function relearn() {
  renderToday()
  scene.setHeats(states)
}

function showLook() {
  const ash = document.documentElement.dataset.theme === 'light'
  document.querySelectorAll<HTMLButtonElement>('[data-group="look"] button').forEach((b) => b.classList.toggle('on', b.dataset.v === look.surface))
  document.querySelectorAll<HTMLButtonElement>('[data-group="layer"] button').forEach((b) => b.classList.toggle('on', look[b.dataset.v as (typeof LAYERS)[number]]))
  $('theme').textContent = `theme: ${ash ? 'ash' : 'ember'}`
  $('look-note').textContent = ash ? 'Ash keeps the instrument look' : look.licks && look.surface === 'instrument' ? 'flames need a fire surface' : ''
  $('learned-pct').textContent = `${Math.round(learned * 100)}%`
}

document.querySelectorAll<HTMLButtonElement>('[data-group="view"] button').forEach((b) => (b.onclick = () => setView(b.dataset.v!)))
document.querySelectorAll<HTMLButtonElement>('[data-group="look"] button').forEach(
  (b) =>
    (b.onclick = () => {
      look.surface = b.dataset.v as Look['surface']
      rebuild()
    }),
)
document.querySelectorAll<HTMLButtonElement>('[data-group="layer"] button').forEach(
  (b) =>
    (b.onclick = () => {
      const layer = b.dataset.v as (typeof LAYERS)[number]
      look[layer] = !look[layer]
      rebuild()
    }),
)
const slider = $<HTMLInputElement>('learned-level')
slider.value = String(Math.round(learned * 100))
slider.oninput = () => {
  learned = Number(slider.value) / 100
  states = fakeLearner(tracks, topics, edges, learned)
  relearn()
  showLook()
}
$('weeks').onclick = () => {
  letTimePass(states)
  relearn()
}
$('reviews').onclick = () => {
  review(states)
  relearn()
}
$('reboot').onclick = (e) => {
  e.stopPropagation()
  setTimeout(boot, 50)
}
$('calm').onclick = () => {
  calm = !calm
  scene.live = !calm
  $('calm').textContent = `fewer animations: ${calm ? 'on' : 'off'}`
  scene.wake()
}
$('theme').onclick = () => {
  const root = document.documentElement
  if (root.dataset.theme === 'light') delete root.dataset.theme
  else root.dataset.theme = 'light'
  rebuild()
}
$('measure').onclick = measure
$('fold').onclick = () => {
  const lab = $('lab')
  lab.classList.toggle('min')
  $('fold').textContent = lab.classList.contains('min') ? 'lab controls · show' : 'lab controls · hide'
}
document.querySelectorAll<HTMLButtonElement>('.chip').forEach(
  (c) => (c.onclick = () => document.querySelectorAll('.chip').forEach((o) => o.classList.toggle('on', o === c))),
)
$('start').onclick = () => setView('complete')

renderToday()
showLook()
if (query.get('boot') === '0') {
  body.classList.remove('booting')
  $('boot').classList.add('gone')
  setView(view, false)
} else boot()
