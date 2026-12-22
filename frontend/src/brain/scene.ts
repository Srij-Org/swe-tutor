// The ember brain, drawn with three.js behind the Mac's pages (BrainStage) and at a session's end
// (IgniteBrain). Each topic is a crisp disc in its heat, ringed by its depth (a segment per level of
// its target, lit up to the level reached), on a small cut-out of the background so neighbours stay
// apart. Under the topics, the cortex, in one of two looks:
// - Molten (the default, in Ember): dark rock lit so each fold reads as a lump, glowing along its
//   creases where you know the topics beneath (crust.ts), with small flames on the hottest seams, a
//   fibre for every prerequisite, embers adrift for depth and a faint warm haze. Light is rationed and
//   stops at orange; nothing blooms.
// - Instrument (Ash, the light theme): the shape in pin-point dust, brightest where it turns away, a
//   hidden copy of the surface hiding what is behind.
// Kept cheap either way: one antialiased pass with no post-processing, 30 fps while nothing moves the
// camera, a still frame after 20 s idle and nothing while hidden.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { isLight } from '../theme'
import { cortexMesh, fillHeat, heatField, type HeatField } from './cortex'
import { adrift, crust, haze, heatTexture, licks } from './crust'
import { BOOT_AT } from './framing'
import { fibres as fibreCurves, type Fibres } from './fibres'
import {
  BRAIN_CENTRE,
  cerebrum,
  cerebrumNormal,
  fissures,
  gyri,
  lobeOf,
  seeded,
  sphereDir,
  type Brain,
  type BrainEdgeRef,
  type Vec3,
} from './layout'

/** What the brain needs to know about a topic: how hot it is, how deep (of how deep it aims to go),
 * whether it is ready, and whether it is due for review (the fire looks dim the seams round it). */
export type Heat = { heat: number; edge: number; target?: number; state: string; cooling?: boolean }

/** How the brain is drawn. `surface` is the cortex: pin-point dust (Instrument), or rock that glows
 * along its folds (Molten). The rest are layers
 * any surface can wear: small flames on hot seams (fire surfaces only), a fibre for every
 * prerequisite with pulses running along it, embers adrift in the air for depth, a warm haze. */
export type Look = {
  surface: 'instrument' | 'molten'
  licks: boolean
  fibres: boolean
  depth: boolean
  atmosphere: boolean
}

/** Dust, marks and nothing else: the light theme's look. */
export const INSTRUMENT: Look = { surface: 'instrument', licks: false, fibres: false, depth: false, atmosphere: false }
/** The brain's look in Ember: glowing rock, with every layer. */
export const MOLTEN: Look = { surface: 'molten', licks: true, fibres: true, depth: true, atmosphere: true }

/** The page's colour tokens (index.css), read once per scene so the brain matches the theme. */
function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

/** The heat ramp, from the page's tokens (--heat-0..6) so there is one source. */
function readRamp(): string[] {
  const fallback = ['#3a322e', '#5c1d10', '#a3290f', '#e8501c', '#ff8a2b', '#ffc56e', '#fff1dc']
  return fallback.map((f, i) => token(`--heat-${i}`, f))
}

/** Shaders write straight to the screen, so colours go in as plain sRGB. */
const srgb = (hex: string) => new THREE.Vector3(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255))

const RAMP_GLSL = /* glsl */ `
uniform vec3 uRamp[7];
vec3 ramp(float h) {
  float t = clamp(h, 0.0, 1.0) * 6.0;
  int i = int(min(floor(t), 5.0));
  return mix(uRamp[i], uRamp[i + 1], t - float(i));
}`

/** A fragment of colour `c` covering `a`: in Ember, light added to the charcoal; in Ash (the light
 * theme), colour laid on the paper, as much as it covers (see BrainScene.look). */
const EMIT_GLSL = /* glsl */ `
vec4 emit(vec3 c, float a) {
#ifdef ASH
  return vec4(c, clamp(a, 0.0, 1.0));
#else
  return vec4(c * a, 1.0);
#endif
}`

const DUST = 6000 // the cerebrum's dust: pin-points that draw its shape
const MOTES = 160 // specks rising from what is hot
const SPARKS = 480
// On a fire surface the rock draws the shape, so the dust thins to ash specks and the motes to a few sparks.
const SPECKS = 700
const EMBERS = 14
/** How far up the ramp moving light goes on a fire surface: orange (those looks never go yellow). */
const FIRE_CAP = 0.62

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)

/** A value eased over time. A keyed tween replaces any running tween with the same key (a new flight
 * takes over from the last one where it is). */
type Tween = { from: number; to: number; start: number; ms: number; set: (v: number) => void; done?: () => void; key?: string }

/** Where the brain sits: side-on at a point of the window (Today, a corner glyph elsewhere), or
 * free to orbit (the Map; `lobe` flies in to face that track's lobe rather than the whole brain). */
export type Framing = { mode: 'side' | 'orbit'; centreX: number; centreY?: number; distance: number; tilt?: number; lobe?: string }

export class BrainScene {
  readonly renderer: THREE.WebGLRenderer
  readonly camera: THREE.PerspectiveCamera
  readonly controls: OrbitControls
  private scene = new THREE.Scene()
  private group = new THREE.Group()
  /** The light theme (Ash): colour laid on paper rather than light on charcoal (`look`). */
  private ash = isLight()
  private uniforms = {
    uTime: { value: 0 },
    uBoot: { value: 1 },
    uScale: { value: 1000 },
    uDpr: { value: 1 },
    uPointer: { value: new THREE.Vector3(99, 99, 99) },
    uIgnite: { value: -10 },
    uFocus: { value: 0 },
    uCentre: { value: new THREE.Vector3(...BRAIN_CENTRE) },
    uRamp: { value: readRamp().map((c) => srgb(c)) },
    /** The page's background: the cut-out round each topic. */
    uBg: { value: srgb(token('--bg', '#0d0b0a')) },
    /** A level not yet reached: a quiet segment of the ring (a step past the hairlines, either way). */
    uTrack: { value: srgb(this.ash ? '#ab9f94' : '#54483f') },
    /** Ready to start: an open ring. Not started: a dim dot. Cold dust. */
    uReady: { value: srgb(token('--heat-3', '#e8501c')) },
    uGhost: { value: srgb(this.ash ? '#bdb2a8' : '#4a403b') },
    uAsh: { value: srgb(this.ash ? '#9c9088' : '#2e2724') },
    // The looks (set once, in the constructor): the learner's heat over the cortex and its mean,
    // depth and grain on or off, and how far up the ramp moving light may go.
    uHeat: { value: null as THREE.Texture | null },
    uMean: { value: 0 },
    uDepth: { value: 0 },
    uGrain: { value: 0 },
    uCap: { value: 1 },
    /** A session's end: up to four ripples along the seams (where from, and when). */
    uRip: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 1, 0, 99)) },
  }
  private topicGeo = new THREE.BufferGeometry()
  private tissueGeo = new THREE.BufferGeometry()
  private moteGeo = new THREE.BufferGeometry()
  private sparkGeo = new THREE.BufferGeometry()
  private fibres: THREE.LineSegments | null = null
  private fibreMat: THREE.ShaderMaterial
  private style: Look
  /** Fire surfaces: the map of the learner's heat over the cortex, and where sparks leave it. */
  private heatField: HeatField | null = null
  private heatMap: THREE.DataTexture | null = null
  private rise: Vec3[] | null = null
  /** The wiring, when the look has it: every prerequisite's fibre. */
  private wiring: { geo: THREE.BufferGeometry; curves: Fibres } | null = null
  private tissueLink: { topic: number; factor: number }[] = []
  private ids: string[]
  private tweens: Tween[] = []
  private framing: Framing = { mode: 'side', centreX: 0.3, distance: 4.2 }
  /** Where on the window the brain is centred now (it glides between framings rather than cutting). */
  private centre = new THREE.Vector2(0.3, 0.5)
  private recede = 0
  private abort = new AbortController()
  private heats: Map<string, Heat> = new Map()
  private tilt = new THREE.Vector2()
  /** How much of the idle sway is showing, 0..1 (eased, so it never jumps). */
  private sway = 0
  private tiltTarget = new THREE.Vector2()
  private clock = new THREE.Clock()
  private lastInput = performance.now()
  private lastDraw = 0
  private running = false
  private raycaster = new THREE.Raycaster()
  private frameListeners = new Set<() => void>()
  live = true
  onIdle: ((still: boolean) => void) | null = null

  private brain: Brain
  private edges: BrainEdgeRef[]

  constructor(canvas: HTMLCanvasElement, brain: Brain, heats: Map<string, Heat>, edges: BrainEdgeRef[], look: Look = MOLTEN) {
    this.brain = brain
    this.edges = edges
    // Ash keeps the Instrument look: the others are light on charcoal.
    this.style = this.ash ? INSTRUMENT : look
    this.uniforms.uDepth.value = this.style.depth ? 1 : 0
    this.uniforms.uGrain.value = this.style.atmosphere ? 1 : 0
    if (this.fire) {
      this.uniforms.uCap.value = FIRE_CAP
      this.heatField = heatField(brain.placed)
      this.uniforms.uHeat.value = this.heatMap = heatTexture(this.heatField)
      this.rise = brain.placed.map((p) => cerebrum(p.dir, false))
    }
    // Multisampled, so the filaments and the rings' edges are clean. The clear colour is the page's
    // own background, so the canvas reads as the page.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    this.renderer.setClearColor(token('--bg', '#0d0b0a'))
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 1.2
    this.controls.maxDistance = 9
    this.controls.enablePan = false // turn and zoom only: the brain can't be lost off-screen
    this.controls.enabled = false
    this.scene.add(this.group)
    this.ids = brain.placed.map((p) => p.id)
    this.heats = heats

    this.buildTissue()
    this.buildTopics()
    this.buildMotes()
    this.buildSparks()
    this.buildSurface()
    this.buildRing()
    if (this.style.fibres) this.buildWiring()
    if (this.style.atmosphere) this.group.add(haze(this.uniforms))
    if (this.style.depth) this.group.add(adrift(this.uniforms, seeded(53)))
    this.fibreMat = this.fibreMaterial()
    this.applyHeat()

    this.resize()
    const signal = this.abort.signal
    addEventListener('resize', () => this.resize(), { signal })
    addEventListener('pointermove', (e) => this.pointer(e), { signal })
    addEventListener('keydown', () => this.wake(), { signal })
    addEventListener('wheel', () => this.wake(), { passive: true, signal })
    document.addEventListener('visibilitychange', () => (document.hidden ? this.stop() : this.wake()), { signal })
    this.controls.addEventListener('change', () => this.wake())
    // A drag takes over from a flight under way.
    this.controls.addEventListener('start', () => (this.tweens = this.tweens.filter((t) => t.key !== 'camera')))
    this.setFraming(this.framing, false)
  }

  /** Whether the cortex is drawn as a surface (Molten) rather than as dust. */
  private get fire(): boolean {
    return this.style.surface !== 'instrument'
  }

  // ------------------------------------------------------------------ geometry

  /** The cerebrum's dust: pin-points spread evenly over its surface (more where a direction reaches
   * farther), gathered on the ridges of the folds, left out of its two great fissures (so the cleft
   * between the hemispheres and the line over the temporal lobe read as dark lines), and brightest
   * where the surface turns away from you (`aNormal`), so the brain's edge shows in points alone. Each
   * warms with its nearest topic and its lobe. */
  private buildTissue() {
    const rand = seeded(7)
    const N = this.fire ? SPECKS : DUST
    const C = BRAIN_CENTRE
    const pos = new Float32Array(N * 3)
    const nrm = new Float32Array(N * 3)
    const start = new Float32Array(N * 3)
    const size = new Float32Array(N)
    const seed = new Float32Array(N)
    const slot = new Map<string, number[]>() // "side:lobe" -> topic indices
    this.brain.placed.forEach((p, i) => {
      const k = `${p.side}:${p.lobe}`
      slot.set(k, [...(slot.get(k) ?? []), i])
    })
    for (let i = 0; i < N; i++) {
      let u = sphereDir(rand)
      let s = cerebrum(u)
      for (let tries = 0; tries < 40; tries++) {
        const reach = Math.hypot(s[0] - C[0], s[1] - C[1], s[2] - C[2]) / 0.95
        const ridge = Math.min(1, 0.3 + 9 * Math.max(0, gyri(u, u[0] < 0 ? -1 : 1) + 0.02))
        const f = fissures(u)
        const clear = f.longitudinal < 0.25 && f.lateral < 0.45
        if (clear && rand() < reach * reach * ridge) break
        u = sphereDir(rand)
        s = cerebrum(u)
      }
      const side = u[0] < 0 ? -1 : 1
      const r = 0.995 + 0.025 * rand() + (this.fire ? 0.02 : 0)
      if (this.fire) s = cerebrum(u, false) // ash specks ride just above the crust, not in its folds
      const p: Vec3 = [C[0] + (s[0] - C[0]) * r, C[1] + (s[1] - C[1]) * r, C[2] + (s[2] - C[2]) * r]
      pos.set(p, i * 3)
      nrm.set(cerebrumNormal(u), i * 3)
      const far = sphereDir(rand)
      const R = 2.6 + 2 * rand()
      start.set([far[0] * R, far[1] * R, far[2] * R], i * 3)
      size[i] = 0.016 + 0.008 * rand()
      seed[i] = rand()
      const near = slot.get(`${side}:${lobeOf(u, side)}`) ?? []
      let best = 0
      let bestD = Infinity
      for (const ti of near) {
        const q = this.brain.placed[ti].pos
        const dd = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2
        if (dd < bestD) {
          bestD = dd
          best = ti
        }
      }
      const falloff = Math.exp(-Math.sqrt(bestD) * 3.2)
      this.tissueLink.push({ topic: near.length ? best : -1, factor: (0.45 + 0.25 * rand()) * (0.45 + 0.55 * falloff) })
    }
    this.tissueGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.tissueGeo.setAttribute('aNormal', new THREE.BufferAttribute(nrm, 3))
    this.tissueGeo.setAttribute('aStart', new THREE.BufferAttribute(start, 3))
    this.tissueGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    this.tissueGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    this.tissueGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.group.add(new THREE.Points(this.tissueGeo, this.dustMaterial()))
  }

  /** A hidden copy of the cerebrum, just inside its dust. It writes depth and no colour, so dust and
   * rising motes behind the brain are hidden and it reads as solid without being drawn. On a fire
   * surface the cortex itself is drawn instead (and hides what is behind as it goes), with small
   * flames standing on its hot seams when the look has them. */
  private buildSurface() {
    if (this.fire) {
      const cortex = cortexMesh()
      this.group.add(crust(cortex, this.uniforms))
      if (this.style.licks) this.group.add(licks(cortex, this.uniforms))
      return
    }
    const NU = 140
    const NV = 220
    const C = BRAIN_CENTRE
    const pos: number[] = []
    const idx: number[] = []
    for (let i = 0; i <= NU; i++)
      for (let j = 0; j <= NV; j++) {
        const a = (i / NU) * Math.PI
        const b = (j / NV) * Math.PI * 2
        const s = cerebrum([Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)])
        pos.push(C[0] + (s[0] - C[0]) * 0.985, C[1] + (s[1] - C[1]) * 0.985, C[2] + (s[2] - C[2]) * 0.985)
      }
    for (let i = 0; i < NU; i++)
      for (let j = 0; j < NV; j++) {
        const a = i * (NV + 1) + j
        const b = a + NV + 1
        idx.push(a, b, a + 1, b, b + 1, a + 1)
      }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    const hide = new THREE.ShaderMaterial({
      colorWrite: false,
      side: THREE.DoubleSide,
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'void main() {}',
    })
    this.group.add(new THREE.Mesh(geo, hide))
  }

  /** The topics, drawn over everything else: they show through the brain's surface, but among
   * themselves the nearer covers the farther (depth is cleared just before them), and those on the far
   * side of the brain are fainter, so it reads in depth as it turns. */
  private buildTopics() {
    const rand = seeded(11)
    const N = this.brain.placed.length
    const pos = new Float32Array(N * 3)
    const start = new Float32Array(N * 3)
    this.brain.placed.forEach((p, i) => {
      pos.set(p.pos, i * 3)
      const far = sphereDir(rand)
      start.set([far[0] * 3.5, far[1] * 3.5, far[2] * 3.5], i * 3)
    })
    this.topicGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.topicGeo.setAttribute('aStart', new THREE.BufferAttribute(start, 3))
    this.topicGeo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1))
    for (const a of ['aKind', 'aHeat', 'aDim', 'aEdge', 'aTarget']) this.topicGeo.setAttribute(a, new THREE.BufferAttribute(new Float32Array(N), 1))
    const pts = new THREE.Points(this.topicGeo, this.topicMaterial())
    pts.renderOrder = 3
    pts.onBeforeRender = (renderer) => renderer.clearDepth()
    this.group.add(pts)
  }

  /** Fine specks rising from what is hot, cooling as they climb: the brain's one constant motion. */
  private buildMotes() {
    const rand = seeded(23)
    const N = this.fire ? EMBERS : MOTES
    this.moteGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    this.moteGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1))
    this.moteGeo.setAttribute('aSpeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, () => 0.06 + 0.1 * rand()), 1))
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uTime, uScale, uBoot, uDpr, uCap; uniform vec3 uPointer;
        attribute float aHeat, aSeed, aSpeed;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float life = fract(uTime * aSpeed + aSeed);
          vec3 p = position;
          p.y += life * 0.6;
          p.x += sin(uTime * 0.9 + aSeed * 31.0) * 0.04 * life;
          p.z += cos(uTime * 0.7 + aSeed * 17.0) * 0.04 * life;
          vec3 dp = p - uPointer;
          p += normalize(dp + 1e-5) * 0.12 * smoothstep(0.4, 0.0, length(dp));
          vAlpha = aHeat * smoothstep(0.0, 0.1, life) * (1.0 - life) * smoothstep(0.85, 1.0, uBoot);
          vColor = ramp(min(clamp(aHeat - life * 0.45, 0.0, 1.0), uCap));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(0.012 * uScale / -mv.z, 2.0 * uDpr, 4.0 * uDpr);
        }`,
      fragmentShader: /* glsl */ `
        ${EMIT_GLSL}
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float a = 1.0 - smoothstep(0.32, 0.5, length(gl_PointCoord - 0.5));
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = emit(vColor, a * vAlpha);
        }`,
    })
    this.group.add(new THREE.Points(this.moteGeo, this.look(mat)))
  }

  private buildSparks() {
    const N = SPARKS
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    this.sparkGeo.setAttribute('aVel', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    this.sparkGeo.setAttribute('aDelay', new THREE.BufferAttribute(new Float32Array(N).fill(99), 1))
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uIgnite, uScale, uDpr, uCap; attribute vec3 aVel; attribute float aDelay;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float t = uIgnite - aDelay;
          float life = clamp(t / 1.7, 0.0, 1.0);
          vec3 p = position + aVel * (t + 0.04) + vec3(0.0, -0.35, 0.0) * t * t;
          vAlpha = step(0.0, t) * (1.0 - life);
          vColor = ramp(min(1.0 - life * 0.55, uCap));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(0.012 * uScale * (1.0 - life * 0.6) / -mv.z, 1.8 * uDpr, 3.5 * uDpr);
        }`,
      fragmentShader: /* glsl */ `
        ${EMIT_GLSL}
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float a = 1.0 - smoothstep(0.3, 0.5, length(gl_PointCoord - 0.5));
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = emit(vColor, a * vAlpha);
        }`,
    })
    if (this.fire) {
      // Hundreds of orange sparks added together would sum to yellow: take the brightest instead.
      mat.blending = THREE.CustomBlending
      mat.blendEquation = THREE.MaxEquation
      mat.blendSrc = mat.blendDst = THREE.OneFactor
    }
    const pts = new THREE.Points(this.sparkGeo, this.look(mat))
    pts.renderOrder = 4
    this.group.add(pts)
  }

  private fibreMaterial(): THREE.ShaderMaterial {
    return this.look(new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aT; varying float vT;
        void main() {
          vT = aT;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        ${EMIT_GLSL}
        uniform float uTime; varying float vT;
        void main() {
          float d = vT - fract(uTime * 0.45);
          float pulse = exp(-d * d * 90.0);
          gl_FragColor = emit(ramp(0.66 + 0.34 * pulse), 0.5 + 0.5 * pulse);
        }`,
    }))
  }

  /** A graduated ring round the brain, level with its underside, like the dial under an instrument's
   * specimen: a hairline circle, a tick every 5 degrees and a longer one every 30. The brain hides
   * the part behind it, so it reads as passing round. */
  private buildRing() {
    const R = 1.32
    const Y = -0.34
    const pos: number[] = []
    const seg = 180
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2
      const b = ((i + 1) / seg) * Math.PI * 2
      pos.push(Math.cos(a) * R, Y, Math.sin(a) * R, Math.cos(b) * R, Y, Math.sin(b) * R)
    }
    for (let d = 0; d < 360; d += 5) {
      const a = (d / 180) * Math.PI
      const len = d % 30 === 0 ? 0.07 : 0.03
      pos.push(Math.cos(a) * R, Y, Math.sin(a) * R, Math.cos(a) * (R + len), Y, Math.sin(a) * (R + len))
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    const mat = this.look(
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          uniform vec3 uCentre;
          varying float vFar;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vFar = smoothstep(0.3, -1.2, mv.z - (modelViewMatrix * vec4(uCentre, 1.0)).z);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          ${EMIT_GLSL}
          uniform vec3 uGhost; uniform float uBoot;
          varying float vFar;
          void main() {
            gl_FragColor = emit(uGhost * 1.6, (0.55 - 0.35 * vFar) * smoothstep(0.6, 1.0, uBoot));
          }`,
      }),
    )
    const ring = new THREE.LineSegments(geo, mat)
    ring.renderOrder = 0.5
    this.group.add(ring)
  }

  /** The brain's wiring, when the look has it: a fibre for every prerequisite, each as warm as the
   * topics at its ends (so what is not yet known stays dark), fainter the farther back it runs, with
   * a pulse leaving each known topic now and then toward what it leads to. Fibres take the brighter
   * of themselves and what is behind instead of adding to it: hundreds cross in the middle of the
   * brain, and added up they would make a blob. A selected chain (`select`) is drawn over them. */
  private buildWiring() {
    const curves = fibreCurves(this.brain, this.edges)
    const n = curves.along.length
    const seed = new Float32Array(n)
    const rand = seeded(41)
    const per = curves.segments * 2
    curves.ends.forEach((_, e) => seed.fill(rand(), e * per, (e + 1) * per))
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(curves.position, 3))
    geo.setAttribute('aT', new THREE.BufferAttribute(curves.along, 1))
    geo.setAttribute('aFrom', new THREE.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('aTo', new THREE.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      vertexShader: /* glsl */ `
        uniform vec3 uCentre;
        attribute float aT, aFrom, aTo, aSeed;
        varying float vT, vHeat, vFrom, vSeed, vFar;
        void main() {
          vT = aT;
          vFrom = aFrom;
          vSeed = aSeed;
          vHeat = mix(aFrom, aTo, aT);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vFar = smoothstep(0.15, -0.7, mv.z - (modelViewMatrix * vec4(uCentre, 1.0)).z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uTime, uBoot, uCap, uFocus;
        varying float vT, vHeat, vFrom, vSeed, vFar;
        void main() {
          float warm = smoothstep(0.02, 0.35, vHeat);
          float d = vT - fract(uTime * 0.11 + vSeed) * 3.5;
          float pulse = exp(-d * d * 260.0) * smoothstep(0.05, 0.3, vFrom);
          float a = (0.06 + 0.3 * warm) * (1.0 - 0.6 * vFar) + 0.9 * pulse;
          // The boot draws each fibre in from its prerequisite as the checklist reads "wiring".
          float drawn = clamp((uBoot - ${BOOT_AT.wiring.toFixed(3)}) / 0.3, 0.0, 1.0);
          a *= step(vT, drawn) * (1.0 - 0.7 * uFocus);
          gl_FragColor = vec4(ramp(min(uCap, 0.2 + 0.5 * vHeat + 0.45 * pulse)) * a, 1.0);
        }`,
    })
    const lines = new THREE.LineSegments(geo, mat)
    lines.renderOrder = 0.9
    this.group.add(lines)
    this.wiring = { geo, curves }
  }

  /** The dust: pin-points about two pixels across, cold where nothing near is known and warming with
   * the topics round them; strongest where the surface turns away (the brain's edge: brighter on the
   * charcoal, darker on the paper). */
  private dustMaterial(): THREE.ShaderMaterial {
    return this.look(new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uBoot, uScale, uDpr; uniform vec3 uPointer, uAsh;
        attribute vec3 aStart, aNormal; attribute float aHeat, aSize, aSeed;
        varying vec3 vColor; varying float vAlpha, vPx;
        void main() {
          float b = clamp((uBoot - aSeed * 0.35) / 0.65, 0.0, 1.0);
          b = 1.0 - pow(1.0 - b, 3.0);
          vec3 p = mix(aStart, position, b);
          vec3 n = normalize(normalMatrix * aNormal);
          float rim = pow(1.0 - abs(n.z), 2.0);
          vec3 dp = p - uPointer;
          p += normalize(dp + 1e-5) * 0.035 * smoothstep(0.3, 0.0, length(dp));
          float h = aHeat;
          float warm = smoothstep(0.03, 0.2, h);
#ifdef ASH
          vColor = mix(uAsh, ramp(h * 0.8), warm);
          vAlpha = mix(0.5, 0.3 + 0.4 * h, warm) * (0.35 + 1.3 * rim);
#else
          vColor = mix(uAsh * 1.5 * (1.0 + 2.2 * rim), ramp(h * 0.8) * (1.0 + 1.4 * rim), warm);
          vAlpha = mix(0.5, 0.3 + 0.4 * h, warm);
#endif
          vAlpha *= b;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = max(1.6 * uDpr, aSize * uScale * mix(0.3, 0.45, warm) / -mv.z);
          vPx = gl_PointSize;
        }`,
      fragmentShader: /* glsl */ `
        ${EMIT_GLSL}
        varying vec3 vColor; varying float vAlpha, vPx;
        void main() {
          float a = 1.0 - smoothstep(0.5 - 2.0 / vPx, 0.5, length(gl_PointCoord - 0.5));
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = emit(vColor, a * vAlpha);
        }`,
    }))
  }

  /** A topic, by `aKind`: 1 begun (a disc in its heat, ringed by its depth), 2 not started (a dim dot),
   * 3 ready to start (an open ring). Laid over the scene, in its own colours, on a cut-out of the
   * background, in either theme. */
  private topicMaterial(): THREE.ShaderMaterial {
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: true,
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        uniform float uBoot, uScale, uDpr, uFocus; uniform vec3 uCentre;
        attribute vec3 aStart; attribute float aHeat, aKind, aSeed, aDim, aEdge, aTarget;
        varying float vAlpha, vKind, vHeat, vEdge, vTarget, vPx, vFar;
        void main() {
          float b = clamp((uBoot - aSeed * 0.35) / 0.65, 0.0, 1.0);
          b = 1.0 - pow(1.0 - b, 3.0);
          vec3 p = mix(aStart, position, b);
          // Facing away (on the far side of the brain from you): fainter.
          vec3 w = (modelMatrix * vec4(p, 1.0)).xyz;
          vec3 c = (modelMatrix * vec4(uCentre, 1.0)).xyz;
          float facing = dot(normalize(w - c), normalize(cameraPosition - w));
          vKind = aKind;
          vHeat = aHeat;
          vEdge = aEdge;
          vTarget = max(1.0, aTarget);
          vFar = smoothstep(0.1, -0.35, facing);
          vAlpha = b * (1.0 - 0.85 * uFocus * aDim) * mix(1.0, 0.7, vFar);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float s = uScale / -mv.z;
          // Sizes in screen pixels within limits, so a topic reads the same near or far.
          if (aKind > 2.5) gl_PointSize = clamp(0.032 * s, 9.0 * uDpr, 15.0 * uDpr);
          else if (aKind > 1.5) gl_PointSize = clamp(0.012 * s, 2.6 * uDpr, 4.5 * uDpr);
          else gl_PointSize = clamp((0.05 + 0.012 * aHeat) * s, 13.0 * uDpr, 24.0 * uDpr);
          vPx = gl_PointSize;
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform vec3 uBg, uTrack, uReady, uGhost;
        varying float vAlpha, vKind, vHeat, vEdge, vTarget, vPx, vFar;
        float band(float r, float a, float b, float aa) {
          return smoothstep(a - aa, a + aa, r) * (1.0 - smoothstep(b - aa, b + aa, r));
        }
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float r = length(c);
          float aa = 0.75 / vPx; // half a pixel, in sprite units
          vec3 col;
          float a;
          if (vKind > 2.5) {
            float ring = band(r, 0.3, 0.4, aa) * (1.0 - vFar);
            float pip = (1.0 - smoothstep(0.16 - aa, 0.16 + aa, r)) * vFar;
            col = mix(uBg, uReady, max(ring, pip));
            a = max(max(ring, pip), 0.85 * (1.0 - vFar) * (1.0 - smoothstep(0.46 - aa, 0.46 + aa, r)));
          } else if (vKind > 1.5) {
            col = uGhost;
            a = 1.0 - smoothstep(0.5 - 2.0 * aa, 0.5, r);
          } else {
            float h = vHeat;
            // The ring: a segment per level of the target, clockwise from the top, lit to the level
            // reached; a hairline gap between segments.
            float t = fract(atan(c.x, -c.y) / 6.2831853);
            float seg = floor(t * vTarget);
            float edge = min(fract(t * vTarget), 1.0 - fract(t * vTarget)) / vTarget * 6.2831853 * 0.36 * vPx;
            float gap = vTarget > 1.0 ? smoothstep(0.6, 1.4, edge) : 1.0;
            // Seen from behind the brain, a topic is just its disc: rings there would crowd the near side.
            float ring = band(r, 0.315, 0.4, aa) * gap * (1.0 - vFar);
            float reached = step(seg + 0.5, vEdge);
            vec3 ringCol = mix(uTrack, ramp(clamp(0.3 + 0.75 * h, 0.4, 1.0)), reached);
            float disc = 1.0 - smoothstep(0.18 - aa, 0.18 + aa, r);
            col = mix(mix(uBg, ringCol, ring), ramp(0.22 + 0.78 * h), disc);
            a = max(max(ring, disc), 0.85 * (1.0 - vFar) * (1.0 - smoothstep(0.47 - aa, 0.47 + aa, r)));
          }
          a *= vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(col, a);
        }`,
    })
    return m
  }

  /** Ember draws light added to the charcoal (additive); Ash, the light theme, lays colour on the
   * paper (normal blending), so the marks read as rust and charcoal rather than washing out. */
  private look(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
    if (this.ash) {
      m.blending = THREE.NormalBlending
      m.defines = { ...m.defines, ASH: '' }
    }
    return m
  }

  // ------------------------------------------------------------------ state

  /** Push the learner's heat into the buffers (tissue warms with its nearest topic and its lobe). */
  applyHeat(override?: Map<string, number>, reseedMotes = true) {
    const heat = this.ids.map((id) => override?.get(id) ?? this.heats.get(id)?.heat ?? 0)
    const lobeSum = new Map<string, [number, number]>()
    this.brain.placed.forEach((p, i) => {
      const k = `${p.side}:${p.lobe}`
      const [s, n] = lobeSum.get(k) ?? [0, 0]
      lobeSum.set(k, [s + heat[i], n + 1])
    })
    const attr = (name: string) => this.topicGeo.getAttribute(name) as THREE.BufferAttribute
    const [topicHeat, kind, depth, target] = ['aHeat', 'aKind', 'aEdge', 'aTarget'].map(attr)
    this.ids.forEach((id, i) => {
      const s = this.heats.get(id)
      const h = heat[i]
      topicHeat.setX(i, h)
      depth.setX(i, s?.edge ?? 0)
      target.setX(i, Math.max(s?.target ?? 5, s?.edge ?? 0))
      const lit = (s?.edge ?? 0) > 0 || s?.state === 'learning' || h > 0.01
      kind.setX(i, lit ? 1 : s?.state === 'frontier' ? 3 : 2)
    })
    topicHeat.needsUpdate = kind.needsUpdate = depth.needsUpdate = target.needsUpdate = true

    const tissue = this.tissueGeo.getAttribute('aHeat') as THREE.BufferAttribute
    this.tissueLink.forEach((l, i) => {
      if (l.topic < 0) return tissue.setX(i, 0)
      const p = this.brain.placed[l.topic]
      const [s, n] = lobeSum.get(`${p.side}:${p.lobe}`) ?? [0, 1]
      tissue.setX(i, l.factor * (0.6 * heat[l.topic] + 0.6 * (s / n)))
    })
    tissue.needsUpdate = true

    // A fire surface reads its heat from a map over the cortex (and dims round what is cooling).
    if (this.heatField && this.heatMap) {
      const cooling = this.ids.map((id) => (this.heats.get(id)?.cooling ? 1 : 0))
      this.uniforms.uMean.value = fillHeat(this.heatField, heat, cooling, this.heatMap.image.data as Uint8Array)
      this.heatMap.needsUpdate = true
    } else this.uniforms.uMean.value = Math.min(1, (1.6 * heat.reduce((a, b) => a + b, 0)) / Math.max(1, heat.length))
    if (this.wiring) {
      const { geo, curves } = this.wiring
      const from = geo.getAttribute('aFrom') as THREE.BufferAttribute
      const to = geo.getAttribute('aTo') as THREE.BufferAttribute
      const per = curves.segments * 2
      curves.ends.forEach(([a, b], e) => {
        for (let k = e * per; k < (e + 1) * per; k++) {
          from.setX(k, heat[a])
          to.setX(k, heat[b])
        }
      })
      from.needsUpdate = to.needsUpdate = true
    }

    if (reseedMotes) {
      // Motes rise from what is hot: each picks a source weighted by heat, a few for each hot topic,
      // so they grow with what you know.
      const w = heat.map((h) => Math.max(0, h - 0.3) ** 1.5)
      const total = w.reduce((a, b) => a + b, 0)
      const active = 5 * w.filter((x) => x > 0).length
      const mPos = this.moteGeo.getAttribute('position') as THREE.BufferAttribute
      const mHeat = this.moteGeo.getAttribute('aHeat') as THREE.BufferAttribute
      const rand = seeded(5)
      for (let i = 0; i < mPos.count; i++) {
        let pick = -1
        if (total > 0 && i < active) {
          let r = rand() * total
          for (let j = 0; j < w.length; j++)
            if ((r -= w[j]) <= 0) {
              pick = j
              break
            }
        }
        // (On a fire surface a spark leaves the crust above its topic, not the topic under it.)
        const src = pick >= 0 ? (this.rise?.[pick] ?? this.brain.placed[pick].pos) : ([0, -9, 0] as Vec3)
        mPos.setXYZ(i, src[0] + (rand() - 0.5) * 0.05, src[1] + (rand() - 0.5) * 0.04, src[2] + (rand() - 0.5) * 0.05)
        mHeat.setX(i, pick >= 0 ? heat[pick] : 0)
      }
      mPos.needsUpdate = mHeat.needsUpdate = true
    }
    this.wake()
  }

  /** Draw a topic's prerequisite chain and what it unlocks next as filaments, pulses running along
   * them through it. Returns the topics they join (to bring into focus). */
  select(id: string | null): Set<string> {
    if (this.fibres) {
      this.group.remove(this.fibres)
      this.fibres.geometry.dispose()
      this.fibres = null
    }
    if (!id) {
      this.wake()
      return new Set()
    }
    const { needs, chain } = this.chainOf(id)
    const S = 12
    const pos: number[] = []
    const t: number[] = []
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    const curve = new THREE.QuadraticBezierCurve3(a, c, b)
    for (const e of this.edges) {
      const from = this.brain.byId.get(e.from)
      const to = this.brain.byId.get(e.to)
      if (!from || !to || !((needs.has(e.to) && needs.has(e.from)) || e.from === id)) continue
      a.set(...from.pos)
      b.set(...to.pos)
      c.copy(a).add(b).multiplyScalar(0.5 * 0.55)
      const pts = curve.getPoints(S - 1)
      for (let i = 0; i < S - 1; i++) {
        pos.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z)
        t.push(i / (S - 1), (i + 1) / (S - 1))
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1))
    this.fibres = new THREE.LineSegments(geo, this.fibreMat)
    this.fibres.renderOrder = 1
    this.group.add(this.fibres)
    this.wake()
    return chain
  }

  /** A topic with everything under it (`needs`), and that plus what it unlocks next (`chain`). */
  private chainOf(id: string): { needs: Set<string>; chain: Set<string> } {
    const pre = new Map<string, string[]>()
    for (const e of this.edges) pre.set(e.to, [...(pre.get(e.to) ?? []), e.from])
    const needs = new Set<string>()
    const walk = (x: string) => {
      if (needs.has(x)) return
      needs.add(x)
      for (const p of pre.get(x) ?? []) walk(p)
    }
    walk(id)
    const chain = new Set(needs)
    for (const e of this.edges) if (e.from === id) chain.add(e.to)
    return { needs, chain }
  }

  /** Bring some topics forward and dim the rest; null puts them all back. */
  focus(ids: Set<string> | null) {
    if (ids) {
      const dim = this.topicGeo.getAttribute('aDim') as THREE.BufferAttribute
      this.ids.forEach((id, i) => dim.setX(i, ids.has(id) ? 0 : 1))
      dim.needsUpdate = true
    }
    const u = this.uniforms.uFocus
    this.tween(u.value, ids ? 1 : 0, 450, (v) => (u.value = v), undefined, 'focus')
  }

  /** The end-of-session moment: each topic flares white-hot in turn, throws sparks, then settles. */
  ignite(ids: string[]) {
    if (!ids.length) return
    const pos = this.sparkGeo.getAttribute('position') as THREE.BufferAttribute
    const vel = this.sparkGeo.getAttribute('aVel') as THREE.BufferAttribute
    const delay = this.sparkGeo.getAttribute('aDelay') as THREE.BufferAttribute
    const rand = seeded(31)
    const per = Math.floor(pos.count / Math.max(1, ids.length))
    ids.forEach((id, n) => {
      const p = this.brain.byId.get(id)?.pos ?? [0, 0, 0]
      for (let i = n * per; i < (n + 1) * per; i++) {
        const d = sphereDir(rand)
        const sp = 0.25 + 0.75 * rand()
        pos.setXYZ(i, p[0], p[1], p[2])
        vel.setXYZ(i, d[0] * sp, Math.abs(d[1]) * sp + 0.45, d[2] * sp)
        delay.setX(i, n * 0.45 + rand() * 0.08)
      }
    })
    pos.needsUpdate = vel.needsUpdate = delay.needsUpdate = true
    // On a fire surface each of the first four also sends a ripple out along the seams as it flares.
    this.uniforms.uRip.value.forEach((r, n) => {
      const p = n < ids.length ? this.brain.byId.get(ids[n]) : undefined
      if (p) r.set(p.dir[0], p.dir[1], p.dir[2], n * 0.45 + 0.15)
      else r.set(0, 1, 0, 99)
    })
    this.uniforms.uIgnite.value = 0
    const flare = new Map<string, number>()
    ids.forEach((id) => flare.set(id, 0))
    // Each topic's flare takes 1.3 s and starts 0.45 s after the last one's: long enough for them all.
    const ms = 1300 + 450 * Math.max(0, ids.length - 1)
    this.tween(
      0,
      1,
      ms,
      (t) => {
        ids.forEach((id, n) => {
          const settle = this.heats.get(id)?.heat ?? 0.6
          const local = Math.min(1, Math.max(0, (t * ms - n * 450) / 1300))
          flare.set(id, local < 0.25 ? local * 4 : 1 - (1 - settle) * ease((local - 0.25) / 0.75))
        })
        this.applyHeat(flare, false)
      },
      () => this.applyHeat(),
    )
  }

  /** The boot: points start scattered and converge into the brain, then embers come on. */
  boot(ms = 1900, done?: () => void) {
    this.uniforms.uBoot.value = 0
    this.tween(0, 1, ms, (v) => (this.uniforms.uBoot.value = v), done, 'boot')
  }

  skipBoot() {
    const t = this.tweens.find((x) => x.key === 'boot')
    this.tweens = this.tweens.filter((x) => x !== t)
    this.uniforms.uBoot.value = 1
    t?.done?.()
    this.wake()
  }

  /** Called after every frame is drawn, to move what follows the brain (lobe labels, the Map's card)
   * until the returned function is called. */
  addFrameListener(fn: () => void): () => void {
    this.frameListeners.add(fn)
    this.wake()
    return () => this.frameListeners.delete(fn)
  }

  /** New heat from the server (a review lit a topic, time cooled another). */
  setHeats(heats: Map<string, Heat>) {
    this.heats = heats
    this.applyHeat()
  }

  /** 0..1: how far Today is scrolled; the brain draws back and dims as its second layer comes up. */
  setRecede(p: number) {
    this.recede = Math.max(0, Math.min(1, p))
    this.resize()
  }

  /** Stop drawing and let the GPU memory go (React unmounts, StrictMode remounts). */
  dispose() {
    this.running = false
    this.frameListeners.clear()
    this.abort.abort()
    this.controls.dispose()
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh
      m.geometry?.dispose()
      const mat = m.material as THREE.Material | THREE.Material[] | undefined
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
      else mat?.dispose()
    })
    this.heatMap?.dispose()
    this.renderer.dispose()
  }

  // ------------------------------------------------------------------ camera

  /** Camera distance: size follows window height, but the figure (the brain about 1.8 units long, with
   * room for its rising embers and the cursor tilt) must also fit the width either side of where it is centred. */
  private fit(f: Framing): number {
    const width = 2.5 * (1 + this.recede * 0.3)
    const room = 1.9 * Math.min(f.centreX, 1 - f.centreX) * (innerWidth / innerHeight)
    return Math.max(f.distance, width / (0.573 * room))
  }

  setFraming(f: Framing, animate = true) {
    this.framing = f
    this.controls.enabled = f.mode === 'orbit'
    f = { ...f, distance: this.fit(f) }
    // The controls clamp the camera every frame, even when disabled: give Today the room it needs.
    this.controls.maxDistance = f.mode === 'orbit' ? Math.max(9, f.distance * 1.6) : 100
    this.glide(f.mode === 'orbit' ? 0.5 : f.centreX, f.mode === 'orbit' ? 0.5 : (f.centreY ?? 0.5), animate ? 900 : 0)
    if (f.mode === 'orbit') {
      this.group.rotation.set(0, 0, 0)
      this.group.updateMatrixWorld()
      this.tilt.set(0, 0)
      const home = this.orbitHome()
      const { pos: end, look } = (f.lobe && this.lobeView(f.lobe)) || { pos: home, look: new THREE.Vector3() }
      // The fly-in: from far out and above, slowing as it arrives; then it holds still.
      const startPos = home.clone().multiplyScalar(2.4).add(new THREE.Vector3(0, 2.2, 0))
      this.controls.target.set(0, 0, 0)
      if (animate) this.flyCamera(startPos, end, look, 1400)
      else {
        this.controls.target.copy(look)
        this.camera.position.copy(end)
        this.camera.lookAt(look)
      }
    } else {
      // Side on, the way a brain is drawn, from a little above: the front faces right, toward the content.
      // (Its distance also follows how far Today is scrolled: setRecede.)
      const dir = new THREE.Vector3(-1, 0.32, 0.08).normalize()
      const look = new THREE.Vector3(0, -0.12, 0.02)
      const end = dir.clone().multiplyScalar(f.distance).add(look)
      if (animate) this.flyCamera(this.camera.position.clone(), end, look, 900)
      else {
        this.camera.position.copy(end)
        this.camera.lookAt(look)
      }
      this.controls.target.copy(look)
    }
    this.resize()
  }

  /** The orbit's resting place: three-quarter, from the left and above, the whole brain in view. */
  private orbitHome(): THREE.Vector3 {
    return new THREE.Vector3(-1, 0.45, 0.5).normalize().multiplyScalar(this.fit(this.framing))
  }

  /** Move where the brain is centred on the window (fractions of its width and height), gliding. */
  private glide(x: number, y: number, ms: number) {
    const from = this.centre.clone()
    const to = new THREE.Vector2(x, y)
    const step = (t: number) => {
      this.centre.lerpVectors(from, to, ease(t))
      this.applyView()
    }
    if (ms > 0) this.tween(0, 1, ms, step, undefined, 'centre')
    else step(1)
  }

  /** Centre the brain on the window again (a card beside it has closed). */
  recentre(animate = true) {
    if (this.framing.mode === 'orbit') this.glide(0.5, 0.5, animate ? 700 : 0)
  }

  /** Back out to the whole brain (the Map's Esc). */
  home(animate = true) {
    if (this.framing.mode !== 'orbit') return
    this.recentre(animate)
    this.flyCamera(this.camera.position.clone(), this.orbitHome(), new THREE.Vector3(), animate ? 900 : 0)
  }

  /** Fly round to a topic, far enough out to show its whole chain (what it needs, what it unlocks)
   * in the part of the window left clear: `inset` is what panels cover at the left and right, in CSS
   * px, and the brain slides over to centre in the rest. Turning then circles the chain. */
  flyTo(id: string, inset = { left: 0, right: 0 }, animate = true) {
    const p = this.brain.byId.get(id)
    if (!p) return
    const W = innerWidth
    const clear = Math.max(W * 0.3, W - inset.left - inset.right)
    this.glide((inset.left + W - inset.right) / 2 / W, 0.5, animate ? 900 : 0)
    // The chain's middle, and how far its farthest topic reaches from it.
    const pts = [...this.chainOf(id).chain].flatMap((x) => {
      const q = this.brain.byId.get(x)
      return q ? [new THREE.Vector3(...q.pos).applyMatrix4(this.group.matrixWorld)] : []
    })
    const mid = pts.reduce((a, q) => a.add(q), new THREE.Vector3()).divideScalar(pts.length)
    // From outside the brain on the topic's side, a little above.
    const world = new THREE.Vector3(...p.pos).applyMatrix4(this.group.matrixWorld)
    const out = world.clone().sub(new THREE.Vector3(0, 0.05, 0)).normalize()
    out.y += 0.25
    out.normalize()
    // As near as lets the chain fill most of the clear part (with room for the HUD above and below):
    // look from a first guess, see how far out its topics land on screen, and scale the distance.
    const H = innerHeight
    const cx = (inset.left + W - inset.right) / 2
    const look = this.camera.clone()
    look.setViewOffset(W, H, W / 2 - cx, 0, W, H)
    const at = (d: number) => {
      look.position.copy(mid).addScaledVector(out, d)
      look.lookAt(mid)
      look.updateMatrixWorld()
    }
    const guess = 4
    at(guess)
    let spread = 0.05
    for (const q of pts) {
      const v = q.clone().project(look)
      spread = Math.max(spread, Math.abs(((v.x + 1) / 2) * W - cx) / (clear / 2), Math.abs(v.y) / 0.78)
    }
    const distance = Math.min(7, Math.max(2.4, (guess * spread) / 0.85))
    this.flyCamera(this.camera.position.clone(), mid.clone().addScaledVector(out, distance), mid, animate ? 1100 : 0)
  }

  /** Fly round to face a track's lobe, near enough to tell its topics apart. */
  flyToLobe(track: string, animate = true) {
    const v = this.lobeView(track)
    if (!v) return
    this.recentre(animate)
    this.flyCamera(this.camera.position.clone(), v.pos, v.look, animate ? 1100 : 0)
  }

  /** Where to look at a lobe from: outside it and a little above, aimed just inside its middle. */
  private lobeView(track: string): { pos: THREE.Vector3; look: THREE.Vector3 } | null {
    const ps = this.brain.placed.filter((p) => p.track === track)
    if (!ps.length) return null
    const c = new THREE.Vector3()
    for (const p of ps) c.add(new THREE.Vector3(...p.pos))
    c.divideScalar(ps.length).applyMatrix4(this.group.matrixWorld)
    const out = c.clone().sub(new THREE.Vector3(0, 0.05, 0)).normalize()
    out.y += 0.3
    return { pos: c.clone().add(out.setLength(3.1)), look: c.clone().multiplyScalar(0.8) }
  }

  private flyCamera(from: THREE.Vector3, to: THREE.Vector3, look: THREE.Vector3, ms: number) {
    const target0 = this.controls.target.clone()
    const set = (t: number) => {
      const e = ease(t)
      this.camera.position.lerpVectors(from, to, e)
      this.controls.target.lerpVectors(target0, look, e)
      this.camera.lookAt(this.controls.target)
    }
    if (ms <= 0) return set(1)
    this.tween(0, 1, ms, set, undefined, 'camera')
  }

  // ------------------------------------------------------------------ picking and projection

  /** The topic nearest the pointer on screen, within `reach` CSS px (a lit ember wins over a dark
   * speck beside it), or null. On screen, so it's as easy to hit at any zoom. */
  pick(clientX: number, clientY: number, reach = 14): string | null {
    const v = new THREE.Vector3()
    let best: string | null = null
    let bestD = reach * reach
    this.brain.placed.forEach((p, i) => {
      v.set(...p.pos).applyMatrix4(this.group.matrixWorld).project(this.camera)
      if (v.z > 1) return
      const dx = ((v.x + 1) / 2) * innerWidth - clientX
      const dy = ((1 - v.y) / 2) * innerHeight - clientY
      const d = (dx * dx + dy * dy) * ((this.heats.get(p.id)?.edge ?? 0) > 0 ? 1 : 1.8)
      if (d < bestD) {
        bestD = d
        best = this.ids[i]
      }
    })
    return best
  }

  /** Where a topic is on the window now (CSS px), or null if the brain has no such topic. */
  screenOf(id: string): { x: number; y: number; front: boolean } | null {
    const p = this.brain.byId.get(id)
    return p ? this.toScreen(p.pos, BRAIN_CENTRE) : null
  }

  /** Screen position (CSS px) of a point in brain space; `front` is false when it faces away. */
  toScreen(p: Vec3, centre: Vec3 = [0, 0, 0]): { x: number; y: number; front: boolean } {
    const v = new THREE.Vector3(...p).applyMatrix4(this.group.matrixWorld)
    const c = new THREE.Vector3(...centre).applyMatrix4(this.group.matrixWorld)
    const facing = v.clone().sub(c).normalize().dot(this.camera.position.clone().sub(v).normalize()) > 0.05
    v.project(this.camera)
    return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight, front: facing && v.z < 1 }
  }

  // ------------------------------------------------------------------ loop

  private pointer(e: PointerEvent) {
    this.wake()
    const nx = (e.clientX / innerWidth) * 2 - 1
    const ny = (e.clientY / innerHeight) * 2 - 1
    this.tiltTarget.set(ny * 0.14, nx * 0.22)
    const ndc = new THREE.Vector2(nx, -ny)
    this.raycaster.setFromCamera(ndc, this.camera)
    const plane = new THREE.Plane(this.camera.getWorldDirection(new THREE.Vector3()).negate(), 0)
    const hit = new THREE.Vector3()
    if (this.raycaster.ray.intersectPlane(plane, hit)) this.uniforms.uPointer.value.copy(this.group.worldToLocal(hit))
  }

  private tween(from: number, to: number, ms: number, set: (v: number) => void, done?: () => void, key?: string) {
    if (key) this.tweens = this.tweens.filter((t) => t.key !== key)
    if (!this.live) ms = 1 // Fewer animations: straight to the end
    this.tweens.push({ from, to, start: performance.now(), ms, set, done, key })
    this.wake()
  }

  wake() {
    this.lastInput = performance.now()
    if (!this.running && !document.hidden) {
      this.running = true
      this.onIdle?.(false)
      this.clock.getDelta()
      requestAnimationFrame(this.frame)
    }
  }

  stop() {
    this.running = false
  }

  /** One frame: 60 fps while the camera or a tween is moving, 30 for drifting embers. */
  render() {
    this.renderer.render(this.scene, this.camera)
  }

  private frame = (now: number) => {
    if (!this.running) return
    const busy = this.tweens.length > 0 || this.framing.mode === 'orbit'
    if (this.live && now - this.lastDraw < 1000 / (busy ? 60 : 30) - 2) {
      requestAnimationFrame(this.frame)
      return
    }
    this.lastDraw = now
    const dt = Math.min(0.05, this.clock.getDelta())
    if (this.live) {
      this.uniforms.uTime.value += dt
      if (this.uniforms.uIgnite.value > -5) this.uniforms.uIgnite.value += dt
    }
    for (const t of [...this.tweens]) {
      if (!this.tweens.includes(t)) continue // one that has just started took its place
      const k = Math.min(1, (performance.now() - t.start) / t.ms)
      t.set(t.from + (t.to - t.from) * k)
      if (k < 1) continue
      this.tweens = this.tweens.filter((x) => x !== t) // before `done`, which may start another (the boot starts the flare)
      t.done?.()
    }
    if (this.framing.mode === 'side') {
      this.tilt.lerp(this.tiltTarget, this.live ? 0.08 : 1)
      // A slow sway while you're about, easing to stillness before the brain stops drawing (20 s idle).
      const idleFor = performance.now() - this.lastInput
      const want = this.live ? 1 - Math.min(1, Math.max(0, (idleFor - 10000) / 8000)) : 0
      this.sway += (want - this.sway) * (this.live ? 0.03 : 1)
      const swing = this.sway * 0.07 * Math.sin(this.uniforms.uTime.value * 0.22)
      this.group.rotation.set(this.tilt.x + (this.framing.tilt ?? 0), this.tilt.y + swing, 0)
    }
    this.controls.update()
    this.render()
    for (const f of this.frameListeners) f()
    const idle = performance.now() - this.lastInput > 20000 && this.tweens.length === 0
    if ((!this.live && this.tweens.length === 0) || idle) {
      this.running = false
      this.onIdle?.(true)
      return
    }
    requestAnimationFrame(this.frame)
  }

  resize() {
    const dpr = Math.min(devicePixelRatio, 2) // crisp on a Retina screen
    const W = innerWidth
    const H = innerHeight
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(W, H, false)
    this.camera.aspect = W / H
    if (this.framing.mode === 'side' && this.tweens.length === 0) {
      const off = this.camera.position.clone().sub(this.controls.target)
      this.camera.position.copy(this.controls.target).add(off.setLength(this.fit(this.framing)))
    }
    this.applyView()
    this.uniforms.uScale.value = (H * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)))
    this.uniforms.uDpr.value = dpr
    this.wake()
  }

  /** Centre the brain at `centre` on the window (an offset view, so perspective stays natural). */
  private applyView() {
    const W = innerWidth
    const H = innerHeight
    this.camera.setViewOffset(W, H, W / 2 - this.centre.x * W, H / 2 - this.centre.y * H, W, H)
    this.camera.updateProjectionMatrix()
  }
}

/** A point just outside a track's lobe, and the brain's centre (for facing tests). */
export const lobeAnchor = (brain: Brain, track: string): { pos: Vec3; centre: Vec3 } => {
  const ps = brain.placed.filter((p) => p.track === track)
  const c = ps.reduce<Vec3>((a, p) => [a[0] + p.pos[0], a[1] + p.pos[1], a[2] + p.pos[2]], [0, 0, 0])
  const n = Math.max(1, ps.length)
  const m: Vec3 = [c[0] / n, c[1] / n, c[2] / n]
  const o = BRAIN_CENTRE
  const pos: Vec3 = [o[0] + (m[0] - o[0]) * 1.45, o[1] + (m[1] - o[1]) * 1.45, o[2] + (m[2] - o[2]) * 1.45]
  return { pos, centre: o }
}
