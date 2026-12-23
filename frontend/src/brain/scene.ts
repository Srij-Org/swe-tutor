// The ember brain, drawn with three.js behind the Mac's pages (BrainStage) and at a session's end
// (IgniteBrain). Each topic is a crisp disc in its heat, ringed by its depth (a segment per level of
// its target, lit up to the level reached), on a small cut-out of the background so neighbours stay
// apart. Only what you can use shows: topics on the side facing you, and those not started only in the
// region you point at or pick. Under the topics, the cortex, in one of two looks:
// - Molten (the default, in Ember): obsidian, lit so each fold reads as a ridge, glowing along its creases
//   where you know the topics beneath (crust.ts), with small flames on the hottest seams, embers adrift for
//   depth and a faint warm haze. Light is rationed and stops at orange; nothing blooms.
// - Instrument (Ash, the light theme): the shape in pin-point dust, brightest where it turns away, a
//   hidden copy of the surface hiding what is behind.
// Kept cheap either way: one antialiased pass with no post-processing, 30 fps while nothing moves the
// camera, a still frame after 20 s idle and nothing while hidden.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { motionAllowed } from '../calm'
import { isLight } from '../theme'
import { cortexMesh, fillHeat, fillSpot, heatField, spotOn, type HeatField } from './cortex'
import { adrift, crust, haze, heatTexture, licks } from './crust'
import { fibre } from './fibres'
import { ANGLE, eyeFrom, fitIn, projector, swing, type Room, type View } from './fit'
import { GLIDE_MS, onHalf, SIDE_FROM, SIDE_LOOK, type Half } from './framing'
import { BEHIND, FACING, facing, inView, leads, leadTo, nearestMark, waysToSee } from './marks'
import { Tweens } from './tweens'
import {
  BRAIN_CENTRE,
  cerebrum,
  cerebrumNormal,
  fissures,
  gyri,
  lobeKey,
  seeded,
  sphereDir,
  struck,
  type Brain,
  type BrainEdgeRef,
  type Vec3,
} from './layout'

/** What the brain needs to know about a topic: how hot it is, how deep (of how deep it aims to go),
 * whether it is ready, and whether it is due for review (the fire looks dim the seams round it). */
export type Heat = { heat: number; edge: number; target?: number; state: string; cooling?: boolean }

/** How the brain is drawn. `surface` is the cortex: pin-point dust (Instrument), or solid obsidian that
 * glows along its folds (Molten). The rest are layers any surface can wear: small flames on hot seams (fire
 * surfaces only), embers adrift in the air for depth, a warm haze. */
export type Look = {
  surface: 'instrument' | 'molten'
  licks: boolean
  depth: boolean
  atmosphere: boolean
}

/** Dust, marks and nothing else: the light theme's look. */
export const INSTRUMENT: Look = { surface: 'instrument', licks: false, depth: false, atmosphere: false }
/** The brain's look in Ember: glowing obsidian, with every layer. */
export const MOLTEN: Look = { surface: 'molten', licks: true, depth: true, atmosphere: true }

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
const EMBERS = 14 // on a fire surface the motes thin to a few sparks
/** How far up the ramp moving light goes on a fire surface: orange (those looks never go yellow). */
const FIRE_CAP = 0.62

/** How long new heat takes to show. */
const WARM_MS = 700
/** A session's end: how long each topic's flare takes, the most time between two, and how long its sparks and its
 * ripple along the seams go on. */
const FLARE_MS = 900
const FLARE_GAP_MS = 450
const EMBERS_MS = 2300
/** The Map: how far off the whole brain is looked at from, and from which side: the left, above and in front. */
const HOME = 5.4
const HOME_FROM: Vec3 = [-1, 0.45, 0.5]
const UPRIGHT = new THREE.Vector2()

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)

/** Where the brain sits: side on in a part of the window (Today, a corner elsewhere; `facing`, turned so those topics
 * can be seen), or free to turn about the middle of it (the Map; `lobe` goes to that track's region instead). */
export type Framing = ({ mode: 'side'; room: Room; facing?: string[] } | { mode: 'orbit'; lobe?: string }) & { half?: Half }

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
    /** How far the topics just shown or put away (`aShow`, from `aWas`) have got, and the lines just drawn, 0..1. */
    uShow: { value: 1 },
    uLines: { value: 1 },
    uCentre: { value: new THREE.Vector3(...BRAIN_CENTRE) },
    uRamp: { value: readRamp().map((c) => srgb(c)) },
    /** The page's background: the cut-out round each topic. */
    uBg: { value: srgb(token('--bg', '#0d0b0a')) },
    /** A level not yet reached: a quiet segment of the ring (a step past the hairlines, either way). */
    uTrack: { value: srgb(this.ash ? '#ab9f94' : '#54483f') },
    /** Ready to start: an open ring. Not started: a dim dot. Cold dust. */
    uReady: { value: srgb(token('--heat-3', '#e8501c')) },
    uGhost: { value: srgb(token('--faint', '#857a72')) },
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
  /** Fire surfaces: the map of the learner's heat over the cortex. */
  private heatField: HeatField | null = null
  private heatMap: THREE.DataTexture | null = null
  /** Where each topic's mark is, on the surface, and which way the surface faces there. */
  private at: Vec3[]
  private out: Vec3[]
  /** What shows though it isn't started: the topics in focus, those the lines join (`drawn`'s chain), and those of
   * the region pointed at. */
  private focused: Set<string> | null = null
  private drawn: string | null = null
  private joined = new Set<string>()
  private revealed: string | null = null
  /** The region brought forward (`spotlight`), and how each part of the map (or each speck of dust) is lit for it now. */
  private spotlit: string | null = null
  private spot = new Float32Array()
  private tissueLink: { topic: number; factor: number; lobe: string }[] = []
  private ids: string[]
  private tweens = new Tweens()
  /** The place it has on the page, side on, once it gets there; null while it is free to turn (or has none yet). */
  resting: View | null = null
  private restingKey = ''
  private half: Half = 'left'
  private placed = false
  /** Where on the window what it's aimed at is now (fractions of it), and how much it is enlarged. */
  private centre = new THREE.Vector2(0.5, 0.5)
  private zoom = 1
  private recede = 0
  private abort = new AbortController()
  private heats: Map<string, Heat> = new Map()
  /** The heat that shows now, topic by topic, and how much of it is due for review (0 or 1, but for a moment). */
  private heat: Float32Array
  private cool: Float32Array
  private tilt = new THREE.Vector2()
  /** How much of the idle sway is showing, 0..1 (eased, so it never jumps). */
  private sway = 0
  private tiltTarget = new THREE.Vector2()
  private lastInput = performance.now()
  private lastDraw = 0
  private running = false
  private raycaster = new THREE.Raycaster()
  private frameListeners = new Set<() => void>()
  /** Whether it moves by itself (its seams breathe, it leans with the pointer). It still goes where it's sent. */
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
    }
    this.at = brain.placed.map((p) => cerebrum(p.dir, false))
    this.out = brain.placed.map((p) => cerebrumNormal(p.dir))
    // Multisampled, so the filaments and the rings' edges are clean. The clear colour is the page's
    // own background, so the canvas reads as the page.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    this.renderer.setClearColor(token('--bg', '#0d0b0a'))
    this.camera = new THREE.PerspectiveCamera(ANGLE, 1, 0.05, 60)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 1.2
    this.controls.maxDistance = 9
    this.controls.enablePan = false // turn and zoom only: the brain can't be lost off-screen
    this.controls.enabled = false
    this.scene.add(this.group)
    this.ids = brain.placed.map((p) => p.id)
    this.heat = new Float32Array(this.ids.length)
    this.cool = new Float32Array(this.ids.length)

    if (!this.fire) this.buildTissue()
    this.buildTopics()
    this.buildMotes()
    this.buildSparks()
    this.buildSurface()
    if (this.style.atmosphere) this.group.add(haze(this.uniforms))
    if (this.style.depth) this.group.add(adrift(this.uniforms, seeded(53)))
    this.fibreMat = this.fibreMaterial()
    this.spot = new Float32Array(this.heatField ? this.heatField.width * this.heatField.height : DUST)
    this.light(this.spot, this.spot, 1)
    this.setHeats(heats, 0)

    this.resize()
    const signal = this.abort.signal
    addEventListener('resize', () => this.resize(), { signal })
    addEventListener('pointermove', (e) => this.pointer(e), { signal })
    // (Where it is a still frame, nothing you do on the page changes it, so there is nothing to draw.)
    const stir = () => {
      if (this.live) this.wake()
    }
    addEventListener('keydown', stir, { signal })
    addEventListener('wheel', stir, { passive: true, signal })
    document.addEventListener('visibilitychange', () => (document.hidden ? this.stop() : this.wake()), { signal })
    this.controls.addEventListener('change', () => this.wake())
    // A drag takes over from a flight under way.
    this.controls.addEventListener('start', () => this.tweens.drop('camera'))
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
    const N = DUST
    const C = BRAIN_CENTRE
    const pos = new Float32Array(N * 3)
    const nrm = new Float32Array(N * 3)
    const start = new Float32Array(N * 3)
    const size = new Float32Array(N)
    const seed = new Float32Array(N)
    const slot = new Map<string, number[]>() // a lobe -> the topics in it
    this.brain.placed.forEach((p, i) => slot.set(lobeKey(p), [...(slot.get(lobeKey(p)) ?? []), i]))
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
      const r = 0.995 + 0.025 * rand()
      const p: Vec3 = [C[0] + (s[0] - C[0]) * r, C[1] + (s[1] - C[1]) * r, C[2] + (s[2] - C[2]) * r]
      pos.set(p, i * 3)
      nrm.set(cerebrumNormal(u), i * 3)
      const far = sphereDir(rand)
      const R = 2.6 + 2 * rand()
      start.set([far[0] * R, far[1] * R, far[2] * R], i * 3)
      size[i] = 0.016 + 0.008 * rand()
      seed[i] = rand()
      const lobe = lobeKey(this.brain.lobeAt(u))
      const near = slot.get(lobe) ?? []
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
      this.tissueLink.push({ topic: near.length ? best : -1, factor: (0.45 + 0.25 * rand()) * (0.45 + 0.55 * falloff), lobe })
    }
    this.tissueGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.tissueGeo.setAttribute('aNormal', new THREE.BufferAttribute(nrm, 3))
    this.tissueGeo.setAttribute('aStart', new THREE.BufferAttribute(start, 3))
    this.tissueGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    this.tissueGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    this.tissueGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.tissueGeo.setAttribute('aSpot', new THREE.BufferAttribute(new Float32Array(N), 1))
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

  /** The topics, on the brain's surface, the nearer covering the farther. The brain hides those it is in front of,
   * until it is turned to them. */
  private buildTopics() {
    const rand = seeded(11)
    const N = this.brain.placed.length
    const pos = new Float32Array(N * 3)
    const start = new Float32Array(N * 3)
    this.at.forEach((p, i) => {
      pos.set(p, i * 3)
      const far = sphereDir(rand)
      start.set([far[0] * 3.5, far[1] * 3.5, far[2] * 3.5], i * 3)
    })
    this.topicGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.topicGeo.setAttribute('aOut', new THREE.BufferAttribute(Float32Array.from(this.out.flat()), 3))
    this.topicGeo.setAttribute('aStart', new THREE.BufferAttribute(start, 3))
    this.topicGeo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1))
    for (const a of ['aKind', 'aHeat', 'aDim', 'aEdge', 'aTarget', 'aShow', 'aWas']) this.topicGeo.setAttribute(a, new THREE.BufferAttribute(new Float32Array(N), 1))
    const pts = new THREE.Points(this.topicGeo, this.topicMaterial())
    pts.renderOrder = 3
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
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aT; varying float vT;
        void main() {
          vT = aT;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          // Judged a little nearer than it is, so the folds don't swallow its ends; the brain still hides the far side.
          vec4 nearer = projectionMatrix * (mv + vec4(0.0, 0.0, 0.04, 0.0));
          gl_Position.z = nearer.z / nearer.w * gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        ${EMIT_GLSL}
        uniform float uTime, uLines; varying float vT;
        void main() {
          float d = vT - fract(uTime * 0.45);
          float pulse = exp(-d * d * 90.0);
          gl_FragColor = emit(ramp(0.66 + 0.34 * pulse), (0.5 + 0.5 * pulse) * uLines);
        }`,
    }))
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
        attribute vec3 aStart, aNormal; attribute float aHeat, aSize, aSeed, aSpot;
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
          // One region brought forward (aSpot: 1 there, -1 elsewhere): it takes on the heat's red, and the rest thins.
          vColor = mix(vColor, ramp(0.5), 0.6 * max(aSpot, 0.0) * (1.0 - warm));
          vAlpha *= b * (1.0 + 0.9 * max(aSpot, 0.0) + 0.6 * min(aSpot, 0.0));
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

  /** A topic, by `aKind`: 1 begun (a disc in its heat, ringed by its depth), 2 not started (a dim dot, out of
   * sight until it is wanted), 3 ready to start (an open ring). They shrink with the brain, down to plain
   * specks of heat in a corner, where a ring couldn't be read. Laid over the scene, in its own colours, on a
   * cut-out of the background, in either theme. */
  private topicMaterial(): THREE.ShaderMaterial {
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: true,
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        uniform float uBoot, uScale, uDpr, uFocus, uShow;
        attribute vec3 aStart, aOut; attribute float aHeat, aKind, aSeed, aDim, aEdge, aTarget, aShow, aWas;
        varying float vAlpha, vKind, vHeat, vEdge, vTarget, vPx, vRings;
        void main() {
          float b = clamp((uBoot - aSeed * 0.35) / 0.65, 0.0, 1.0);
          b = 1.0 - pow(1.0 - b, 3.0);
          vec3 p = mix(aStart, position, b);
          vec3 w = (modelMatrix * vec4(p, 1.0)).xyz;
          float facing = dot(normalize(mat3(modelMatrix) * aOut), normalize(cameraPosition - w));
          vKind = aKind;
          vHeat = aHeat;
          vEdge = aEdge;
          vTarget = max(1.0, aTarget);
          vAlpha = b * (1.0 - 0.85 * uFocus * aDim) * mix(1.0, smoothstep(${FACING.gone}, ${FACING.full}, facing), b);
          if (aKind > 1.5 && aKind < 2.5) vAlpha *= mix(aWas, aShow, uShow);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          // Judged a little nearer than it is, so its own fold never cuts into it.
          vec4 nearer = projectionMatrix * (mv + vec4(0.0, 0.0, ${BEHIND}, 0.0));
          gl_Position.z = nearer.z / nearer.w * gl_Position.w;
          float s = uScale / -mv.z;
          if (aKind > 2.5) gl_PointSize = clamp(0.024 * s, 2.0 * uDpr, 10.5 * uDpr);
          else if (aKind > 1.5) gl_PointSize = clamp(0.012 * s, 1.8 * uDpr, 4.0 * uDpr);
          else gl_PointSize = clamp((0.035 + 0.008 * aHeat) * s, 2.0 * uDpr, 17.0 * uDpr);
          vPx = gl_PointSize;
          vRings = smoothstep(6.0, 9.0, vPx / uDpr);
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform vec3 uBg, uTrack, uReady, uGhost;
        varying float vAlpha, vKind, vHeat, vEdge, vTarget, vPx, vRings;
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
            float ring = band(r, 0.3, 0.42, aa);
            col = mix(uBg, uReady, ring);
            a = max(ring, 0.7 * (1.0 - smoothstep(0.46 - aa, 0.46 + aa, r)));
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
            float ring = band(r, 0.315, 0.41, aa) * gap * vRings;
            float reached = step(seg + 0.5, vEdge);
            vec3 ringCol = mix(uTrack, ramp(clamp(0.3 + 0.75 * h, 0.4, 1.0)), reached);
            float size = mix(0.44, 0.19, vRings);
            float disc = 1.0 - smoothstep(size - aa, size + aa, r);
            col = mix(mix(uBg, ringCol, ring), ramp(0.22 + 0.78 * h), disc);
            a = max(max(ring, disc), 0.8 * vRings * (1.0 - smoothstep(0.47 - aa, 0.47 + aa, r)));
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

  /** Show these heats, a topic each, and how much of them is due for review: in the buffers (tissue warms with its
   * nearest topic and its lobe), and, once they've `settled`, in where the motes rise from. */
  private showHeat(heat: Float32Array, cool: Float32Array, settled: boolean) {
    this.heat = heat
    this.cool = cool
    const lobeSum = new Map<string, [number, number]>()
    this.brain.placed.forEach((p, i) => {
      const [s, n] = lobeSum.get(lobeKey(p)) ?? [0, 0]
      lobeSum.set(lobeKey(p), [s + heat[i], n + 1])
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

    // A fire surface reads its heat from a map over the cortex (and dims round what is cooling).
    if (this.heatField && this.heatMap) {
      this.uniforms.uMean.value = fillHeat(this.heatField, heat, cool, this.heatMap.image.data as Uint8Array)
      this.heatMap.needsUpdate = true
    } else {
      const tissue = this.tissueGeo.getAttribute('aHeat') as THREE.BufferAttribute
      this.tissueLink.forEach((l, i) => {
        if (l.topic < 0) return tissue.setX(i, 0)
        const p = this.brain.placed[l.topic]
        const [s, n] = lobeSum.get(lobeKey(p)) ?? [0, 1]
        tissue.setX(i, l.factor * (0.6 * heat[l.topic] + 0.6 * (s / n)))
      })
      tissue.needsUpdate = true
      this.uniforms.uMean.value = Math.min(1, (1.6 * heat.reduce((a, b) => a + b, 0)) / Math.max(1, heat.length))
    }

    if (settled) {
      // Motes rise from what is hot: each picks a source weighted by heat, a few for each hot topic,
      // so they grow with what you know.
      const w = Array.from(heat, (h) => Math.max(0, h - 0.3) ** 1.5)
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
        const src: Vec3 = pick >= 0 ? this.at[pick] : [0, -9, 0]
        mPos.setXYZ(i, src[0] + (rand() - 0.5) * 0.05, src[1] + (rand() - 0.5) * 0.04, src[2] + (rand() - 0.5) * 0.05)
        mHeat.setX(i, pick >= 0 ? heat[pick] : 0)
      }
      mPos.needsUpdate = mHeat.needsUpdate = true
    }
    this.wake()
  }

  /** Draw a topic's prerequisite chain and what it unlocks next as filaments over the surface, pulses running
   * along them through it. Returns the topics they join (to bring into focus), which all show while they do. */
  select(id: string | null): Set<string> {
    if (id === this.drawn) return this.joined
    this.drawn = id
    if (this.fibres) {
      this.group.remove(this.fibres)
      this.fibres.geometry.dispose()
      this.fibres = null
    }
    const { needs, chain } = id ? this.chainOf(id) : { needs: new Set<string>(), chain: new Set<string>() }
    this.joined = chain
    this.showWanted()
    if (!id) return chain
    const pos: number[] = []
    const t: number[] = []
    for (const e of this.edges) {
      const from = this.brain.byId.get(e.from)
      const to = this.brain.byId.get(e.to)
      if (!from || !to || !((needs.has(e.to) && needs.has(e.from)) || e.from === id)) continue
      const line = fibre(from.dir, to.dir)
      for (let i = 1; i < line.length; i++) {
        pos.push(...line[i - 1], ...line[i])
        t.push((i - 1) / (line.length - 1), i / (line.length - 1))
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1))
    this.fibres = new THREE.LineSegments(geo, this.fibreMat)
    this.fibres.renderOrder = 1
    this.group.add(this.fibres)
    this.tween(220, (t) => (this.uniforms.uLines.value = t), 'lines')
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

  /** Which topics show though they aren't started, eased from what showed before. */
  private showWanted() {
    const show = this.topicGeo.getAttribute('aShow') as THREE.BufferAttribute
    const was = this.topicGeo.getAttribute('aWas') as THREE.BufferAttribute
    const u = this.uniforms.uShow
    this.brain.placed.forEach((p, i) => {
      was.setX(i, was.getX(i) + (show.getX(i) - was.getX(i)) * u.value)
      show.setX(i, this.focused?.has(p.id) || this.joined.has(p.id) || this.revealed === lobeKey(p) ? 1 : 0)
    })
    was.needsUpdate = show.needsUpdate = true
    u.value = 0
    this.tween(260, (t) => (u.value = t), 'show')
  }

  /** A track's region, which it may share with another track. */
  private regionOf(track: string | null): string | null {
    const lobe = track ? this.brain.lobeOfTrack.get(track) : undefined
    return lobe ? lobeKey(lobe) : null
  }

  /** Show what isn't started yet in a track's region (null: in none). */
  reveal(track: string | null) {
    const lobe = this.regionOf(track)
    if (lobe === this.revealed) return
    this.revealed = lobe
    this.showWanted()
  }

  /** Bring a track's region forward: it brightens, and the rest of the brain sinks back (null puts it all back). */
  spotlight(track: string | null) {
    const lobe = this.regionOf(track)
    if (lobe === this.spotlit) return
    this.spotlit = lobe
    const from = this.spot
    const to = this.heatField
      ? spotOn(this.heatField, lobe ? (u) => lobeKey(this.brain.lobeAt(u)) === lobe : null)
      : Float32Array.from(this.tissueLink, (l) => (lobe ? (l.lobe === lobe ? 1 : -1) : 0))
    this.tween(220, (t) => this.light(from, to, t), 'spot')
  }

  /** How each part of the brain is lit for the region brought forward: `t` of the way from one to another. */
  private light(from: Float32Array, to: Float32Array, t: number) {
    this.spot = to.map((v, k) => from[k] + (v - from[k]) * t)
    if (this.heatMap) {
      fillSpot(from, to, t, this.heatMap.image.data as Uint8Array)
      this.heatMap.needsUpdate = true
    } else {
      const spot = this.tissueGeo.getAttribute('aSpot') as THREE.BufferAttribute
      spot.copyArray(this.spot)
      spot.needsUpdate = true
    }
  }

  /** The track whose region is under a point of the window (one of them, where two share it), or null off the brain. */
  regionAt(clientX: number, clientY: number): string | null {
    this.raycaster.setFromCamera(new THREE.Vector2((clientX / innerWidth) * 2 - 1, 1 - (clientY / innerHeight) * 2), this.camera)
    const ray = this.raycaster.ray.clone().applyMatrix4(this.group.matrixWorld.clone().invert())
    const u = struck(ray.origin.toArray(), ray.direction.toArray())
    if (!u) return null
    const lobe = lobeKey(this.brain.lobeAt(u))
    for (const [track, l] of this.brain.lobeOfTrack) if (lobeKey(l) === lobe) return track
    return null
  }

  /** Bring some topics forward (showing those not started) and dim the rest; null puts them all back. */
  focus(ids: Set<string> | null) {
    this.focused = ids
    this.showWanted()
    if (ids) {
      const dim = this.topicGeo.getAttribute('aDim') as THREE.BufferAttribute
      this.ids.forEach((id, i) => dim.setX(i, ids.has(id) ? 0 : 1))
      dim.needsUpdate = true
    }
    const u = this.uniforms.uFocus
    const from = u.value
    this.tween(450, (t) => (u.value = from + ((ids ? 1 : 0) - from) * t), 'focus')
  }

  /** The end-of-session moment: dark until `after` ms from now, each topic then flares in turn, throws sparks and
   * settles, all of them within `ms`. Returns the time between two flares, in ms. */
  ignite(ids: string[], after = 0, ms = 1600): number {
    if (!ids.length) return 0
    const gap = ids.length > 1 ? Math.min(FLARE_GAP_MS, (ms - FLARE_MS) / (ids.length - 1)) : 0
    const pos = this.sparkGeo.getAttribute('position') as THREE.BufferAttribute
    const vel = this.sparkGeo.getAttribute('aVel') as THREE.BufferAttribute
    const delay = this.sparkGeo.getAttribute('aDelay') as THREE.BufferAttribute
    const rand = seeded(31)
    const per = Math.floor(pos.count / Math.max(1, ids.length))
    ids.forEach((id, n) => {
      const p = this.at[this.ids.indexOf(id)] ?? [0, 0, 0]
      for (let i = n * per; i < (n + 1) * per; i++) {
        const d = sphereDir(rand)
        const sp = 0.25 + 0.75 * rand()
        pos.setXYZ(i, p[0], p[1], p[2])
        vel.setXYZ(i, d[0] * sp, Math.abs(d[1]) * sp + 0.45, d[2] * sp)
        delay.setX(i, (n * gap) / 1000 + rand() * 0.08)
      }
    })
    pos.needsUpdate = vel.needsUpdate = delay.needsUpdate = true
    // On a fire surface each of the first four also sends a ripple out along the seams as it flares.
    this.uniforms.uRip.value.forEach((r, n) => {
      const p = n < ids.length ? this.brain.byId.get(ids[n]) : undefined
      if (p) r.set(p.dir[0], p.dir[1], p.dir[2], (n * gap) / 1000 + 0.15)
      else r.set(0, 1, 0, 99)
    })
    const at = ids.map((id) => this.ids.indexOf(id))
    const { heat, cool } = this.known()
    const flares = (now: number) => {
      const shown = heat.slice()
      at.forEach((i, n) => {
        if (i < 0) return
        const t = (now - n * gap) / FLARE_MS
        shown[i] = t <= 0 ? 0 : t < 0.25 ? t * 4 : 1 - (1 - heat[i]) * ease((t - 0.25) / 0.75)
      })
      return shown
    }
    // The sparks and ripples keep the same clock, and outlast the flares.
    const flaring = gap * (ids.length - 1) + FLARE_MS
    const all = after + flaring + EMBERS_MS - FLARE_MS
    let settled = false
    const show = (now: number) => {
      this.uniforms.uIgnite.value = now / 1000
      if (settled) return
      settled = now >= flaring
      this.showHeat(settled ? heat : flares(now), cool, settled)
    }
    show(-after)
    this.tween(all, (t) => show(t * all - after), 'ignite', () => (this.uniforms.uIgnite.value = -10))
    return gap
  }

  /** The boot: points start scattered and converge into the brain, then embers come on. */
  boot(ms: number, done?: () => void) {
    this.uniforms.uBoot.value = 0
    this.tween(ms, (t) => (this.uniforms.uBoot.value = t), 'boot', done)
  }

  skipBoot() {
    this.tweens.finish('boot')
    this.wake()
  }

  /** Called after every frame is drawn, to move what follows the brain (Today's lines, the Map's card)
   * until the returned function is called. */
  addFrameListener(fn: () => void): () => void {
    this.frameListeners.add(fn)
    this.wake()
    return () => this.frameListeners.delete(fn)
  }

  /** The heat each topic should show, and whether it's due for review (1 or 0). */
  private known(): { heat: Float32Array; cool: Float32Array } {
    const of = (f: (h: Heat | undefined) => number) => Float32Array.from(this.ids, (id) => f(this.heats.get(id)))
    return { heat: of((h) => h?.heat ?? 0), cool: of((h) => (h?.cooling ? 1 : 0)) }
  }

  /** New heat from the server (a review lit a topic, time cooled another): it warms or cools to it, over `ms`. */
  setHeats(heats: Map<string, Heat>, ms = WARM_MS) {
    this.heats = heats
    const [heat0, cool0] = [this.heat, this.cool]
    const { heat, cool } = this.known()
    const same = heat.every((h, i) => Math.abs(h - heat0[i]) < 0.002 && cool[i] === cool0[i])
    const between = (a: Float32Array, b: Float32Array, t: number) => b.map((v, i) => a[i] + (v - a[i]) * t)
    this.tween(same ? 0 : ms, (t) => (t < 1 ? this.showHeat(between(heat0, heat, t), between(cool0, cool, t), false) : this.showHeat(heat, cool, true)), 'heat')
  }

  /** 0..1: how far Today is scrolled; the brain draws back as its second layer comes up. At once, as you scroll, or
   * over `ms` as it leaves for another page. */
  setRecede(p: number, ms = 0) {
    const from = this.recede
    this.tween(from === p ? 0 : ms, (t) => {
      this.recede = from + (p - from) * ease(t)
      this.applyView()
    }, 'recede')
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

  /** Free to turn, and to be flown about: the Map has it. */
  get free() {
    return this.placed && !this.resting
  }

  /** Send the brain to its place on a page: it glides there from where it is, over `ms` (or, the first time, starts
   * there). */
  setFraming(f: Framing, ms = GLIDE_MS) {
    if (!this.placed) ms = 0
    this.placed = true
    this.half = f.half ?? 'left'
    if (f.mode === 'side') {
      const view = this.sideView(f)
      const key = [innerWidth, innerHeight, view.x, view.y, view.zoom, ...view.eye].map((v) => v.toFixed(2)).join()
      if (key === this.restingKey) return // there already, or on its way
      this.restingKey = key
      this.resting = view
      this.controls.enabled = false
      this.glide(view.x / innerWidth, view.y / innerHeight, view.zoom, ms)
      this.flyCamera(new THREE.Vector3(...view.eye), new THREE.Vector3(...view.look), ms)
    } else {
      this.restingKey = ''
      this.resting = null
      this.controls.enabled = true
      this.controls.maxDistance = Math.max(9, this.orbitHome().length() * 1.6)
      const { pos, look } = (f.lobe && this.lobeView(f.lobe)) || { pos: this.orbitHome(), look: new THREE.Vector3() }
      this.glide(0.5, 0.5, 1, ms)
      this.flyCamera(pos, look, ms)
    }
    this.wake()
  }

  /** Side on in a part of the window, or turned so that as many of some topics as can be are in clear view. */
  private sideView({ room, facing: ids }: Framing & { mode: 'side' }): View {
    const spots = (ids ?? []).map((id) => this.ids.indexOf(id)).filter((i) => i >= 0).map((i) => ({ at: this.at[i], out: this.out[i] }))
    return fitIn(room, innerHeight, facing(spots, onHalf(this.half, SIDE_FROM), (from) => eyeFrom(from, SIDE_LOOK)), SIDE_LOOK)
  }

  /** The Map's resting place: three-quarter, the whole brain in view (from farther off on a narrow window). */
  private orbitHome(): THREE.Vector3 {
    return new THREE.Vector3(...onHalf(this.half, HOME_FROM)).setLength(Math.max(HOME, (4.6 * innerHeight) / innerWidth))
  }

  /** Move where the brain is centred on the window (fractions of its width and height), and how much it is
   * enlarged, gliding. */
  private glide(x: number, y: number, zoom: number, ms: number) {
    const from = this.centre.clone()
    const to = new THREE.Vector2(x, y)
    const zoom0 = this.zoom
    this.tween(ms, (t) => {
      this.centre.lerpVectors(from, to, ease(t))
      this.zoom = zoom0 * (zoom / zoom0) ** ease(t)
      this.applyView()
    }, 'centre')
  }

  /** Centre the brain on the window again (a card beside it has closed). */
  recentre(animate = true) {
    if (!this.resting) this.glide(0.5, 0.5, 1, animate ? 700 : 0)
  }

  /** Back out to the whole brain (the Map's Esc). */
  home(animate = true) {
    if (this.resting) return
    this.recentre(animate)
    this.flyCamera(this.orbitHome(), new THREE.Vector3(), animate ? 900 : 0)
  }

  /** Fly round to a topic, far enough out to show its whole chain (what it needs, what it unlocks)
   * in the part of the window left clear: `inset` is what panels cover at the left and right, in CSS
   * px, and the brain slides over to centre in the rest. Turning then circles the chain. */
  flyTo(id: string, inset = { left: 0, right: 0 }, animate = true) {
    const n = this.ids.indexOf(id)
    if (n < 0) return
    const W = innerWidth
    const H = innerHeight
    const cx = (inset.left + W - inset.right) / 2
    const clear = Math.max(W * 0.3, W - inset.left - inset.right)
    this.glide(cx / W, 0.5, 1, animate ? 900 : 0)
    // From outside the brain on the topic's side, a little above; or, if another part of the brain hides it from
    // there, the nearest way round to that from which it can be seen. (The Map's brain isn't tilted, so the
    // brain's own frame is the world's.)
    const chain = [...this.chainOf(id).chain].map((x) => this.ids.indexOf(x)).filter((i) => i >= 0)
    const from = (way: Vec3) => {
      const out = new THREE.Vector3(...way)
      // The part of its chain on the side seen from there, and its middle.
      const pts = chain.filter((i) => i === n || out.dot(new THREE.Vector3(...this.out[i])) > 0.2).map((i) => new THREE.Vector3(...this.at[i]))
      const mid = pts.reduce((a, q) => a.add(q), new THREE.Vector3()).divideScalar(pts.length)
      // As near as lets the chain fill most of the clear part (with room for the HUD above and below):
      // look from a first guess, see how far out its topics land on screen, and scale the distance.
      const guess = 4
      const look = this.camera.clone()
      look.zoom = 1
      look.setViewOffset(W, H, W / 2 - cx, 0, W, H)
      look.position.copy(mid).addScaledVector(out, guess)
      look.lookAt(mid)
      look.updateMatrixWorld()
      let spread = 0.05
      for (const q of pts) {
        const v = q.clone().project(look)
        spread = Math.max(spread, Math.abs(((v.x + 1) / 2) * W - cx) / (clear / 2), Math.abs(v.y) / 0.78)
      }
      return { mid, eye: mid.clone().addScaledVector(out, Math.min(7, Math.max(2.4, (guess * spread) / 0.85))) }
    }
    const { dir } = this.brain.placed[n]
    const ideal: Vec3 = [dir[0], dir[1] + 0.25, dir[2]]
    const ways = waysToSee(ideal, this.out[n])
    const { mid, eye } = from(ways.find((w) => inView(from(w).eye.toArray(), this.at[n], this.out[n])) ?? ways[0])
    this.flyCamera(eye, mid, animate ? 1100 : 0)
  }

  /** Fly round to face a track's lobe, near enough to tell its topics apart. */
  flyToLobe(track: string, animate = true) {
    const v = this.lobeView(track)
    if (!v || this.resting) return
    this.recentre(animate)
    this.flyCamera(v.pos, v.look, animate ? 1100 : 0)
  }

  /** Turn the brain, no nearer, until a track's region faces you, unless it does. */
  turnTo(track: string) {
    const v = this.lobeView(track)
    if (!v || this.resting) return
    const { target } = this.controls
    const from = this.camera.position.clone().sub(target)
    if (from.clone().normalize().dot(v.pos.clone().normalize()) > 0.5) return
    this.flyCamera(v.pos.setLength(from.length()).add(target), target.clone(), 900)
  }

  /** Where to look at a lobe from: outside it and a little above, aimed just inside its middle. */
  private lobeView(track: string): { pos: THREE.Vector3; look: THREE.Vector3 } | null {
    const ps = this.brain.placed.filter((p) => p.track === track)
    if (!ps.length) return null
    const c = new THREE.Vector3()
    for (const p of ps) c.add(new THREE.Vector3(...p.pos))
    c.divideScalar(ps.length)
    const out = c.clone().sub(new THREE.Vector3(0, 0.05, 0)).normalize()
    out.y += 0.3
    return { pos: c.clone().add(out.setLength(3.1)), look: c.clone().multiplyScalar(0.8) }
  }

  /** Take the camera to a place, looking at a point: round the brain, never through it. */
  private flyCamera(to: THREE.Vector3, look: THREE.Vector3, ms: number) {
    // What's left of a turn by hand ends here (undamped, an update drops it).
    this.controls.enableDamping = false
    this.controls.update()
    this.controls.enableDamping = true
    const look0 = this.controls.target.clone()
    const from = this.camera.position.clone().sub(look0).toArray()
    const away = to.clone().sub(look).toArray()
    this.tween(ms, (t) => {
      this.controls.target.lerpVectors(look0, look, ease(t))
      this.camera.position.set(...swing(from, away, ease(t))).add(this.controls.target)
      this.camera.lookAt(this.controls.target)
    }, 'camera')
  }

  // ------------------------------------------------------------------ picking and projection

  /** Whether a topic can be seen now: it isn't one kept out of sight, and its spot is in view. */
  private seen(i: number): boolean {
    if (this.topicGeo.getAttribute('aKind').getX(i) === 2 && !this.topicGeo.getAttribute('aShow').getX(i)) return false
    return inView(this.group.worldToLocal(this.camera.position.clone()).toArray(), this.at[i], this.out[i])
  }

  /** The topic nearest the pointer on screen, within `reach` CSS px, or null: only one you can see. On screen,
   * so it's as easy to hit at any zoom. */
  pick(clientX: number, clientY: number, reach = 14): string | null {
    const kind = this.topicGeo.getAttribute('aKind')
    const marks = this.at.map((p, i) => ({ ...this.toScreen(p), lit: kind.getX(i) === 1 }))
    return this.ids[nearestMark(marks, clientX, clientY, reach, (i) => this.seen(i))] ?? null
  }

  /** What a label's line runs up to: the first of some topics that can be seen from the brain's place on the page, or
   * (`topic` null) the brain's edge below the first. `x` and `y` are where that is on the window at rest, and `now`
   * where it has got to. Null while it has no such place. */
  lead(topics: string[]): { topic: string | null; x: number; y: number; now: () => { x: number; y: number; front: boolean } } | null {
    const mine = topics.map((id) => this.ids.indexOf(id)).filter((i) => i >= 0)
    if (!this.resting || !mine.length) return null
    const { n, at } = leadTo(this.resting.eye, mine.map((i) => this.brain.placed[i].dir))
    const topic = n < 0 ? null : this.ids[mine[n]]
    return { topic, ...projector(this.resting, innerHeight)(at), now: () => (topic && this.screenOf(topic)) || { ...this.toScreen(at), front: true } }
  }

  /** The half of the brain to show for the most of these labels (each, the topics it's about) to end on one of theirs:
   * `now`, unless more would on the other. */
  halfOf(labels: string[][], now: Half): Half {
    const dirs = labels.map((topics) => topics.map((id) => this.ids.indexOf(id)).filter((i) => i >= 0).map((i) => this.brain.placed[i].dir))
    const on = (half: Half) => leads(eyeFrom(onHalf(half, SIDE_FROM), SIDE_LOOK), dirs)
    const other = now === 'left' ? 'right' : 'left'
    return on(other) > on(now) ? other : now
  }

  /** Where a topic is on the window now (CSS px), and whether it can be seen there; null if the brain has no such topic. */
  screenOf(id: string): { x: number; y: number; front: boolean } | null {
    const i = this.ids.indexOf(id)
    return i < 0 ? null : { ...this.toScreen(this.at[i]), front: this.seen(i) }
  }

  /** Where a point in brain space is on the window (CSS px). */
  toScreen(p: Vec3): { x: number; y: number } {
    const v = new THREE.Vector3(...p).applyMatrix4(this.group.matrixWorld).project(this.camera)
    return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight }
  }

  // ------------------------------------------------------------------ loop

  private pointer(e: PointerEvent) {
    if (!this.live) return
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

  /** Start a movement (`set` is given how far along it is, 0..1), in place of any of the same kind. */
  private tween(ms: number, set: (t: number) => void, key: string, done?: () => void) {
    this.tweens.still = !motionAllowed() // Fewer animations: straight to the end
    this.tweens.start(ms, set, { key, done })
    this.wake()
  }

  wake() {
    this.lastInput = performance.now()
    if (!this.running && !document.hidden && this.placed) {
      this.running = true
      this.onIdle?.(false)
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
    const busy = this.tweens.running || !this.resting
    if (this.live && now - this.lastDraw < 1000 / (busy ? 60 : 30) - 2) {
      requestAnimationFrame(this.frame)
      return
    }
    const dt = Math.min(0.05, (now - this.lastDraw) / 1000)
    this.lastDraw = now
    if (this.live) this.uniforms.uTime.value += dt
    this.tweens.step()
    this.lean()
    if (!this.resting && !this.tweens.has('camera')) this.controls.update()
    this.render()
    for (const f of this.frameListeners) f()
    const idle = performance.now() - this.lastInput > 20000
    if (!this.tweens.running && (idle || !this.live)) {
      this.running = false
      this.onIdle?.(true)
      return
    }
    requestAnimationFrame(this.frame)
  }

  /** Side on, it leans with the pointer, and sways a little while you're about (easing to stillness before it stops
   * drawing, 20 s idle). Free to turn, or where it is a still frame, it stands straight. */
  private lean() {
    const moves = this.live && !!this.resting
    const still = !this.live && !this.tweens.running // nothing more is drawn: it has to be there
    const idleFor = performance.now() - this.lastInput
    const want = moves ? 1 - Math.min(1, Math.max(0, (idleFor - 10000) / 8000)) : 0
    this.tilt.lerp(moves ? this.tiltTarget : UPRIGHT, still ? 1 : moves ? 0.08 : 0.15)
    this.sway += (want - this.sway) * (still ? 1 : moves ? 0.03 : 0.15)
    this.group.rotation.set(this.tilt.x, this.tilt.y + this.sway * 0.07 * Math.sin(this.uniforms.uTime.value * 0.22), 0)
  }

  /** Draw at the window's size now. (Its place on the page, if that changed too, is set by `setFraming`.) */
  resize() {
    const dpr = Math.min(devicePixelRatio, 2) // crisp on a Retina screen
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(innerWidth, innerHeight, false)
    this.uniforms.uDpr.value = dpr
    this.applyView()
    this.wake()
  }

  /** Centre the brain at `centre` on the window (an offset view, so perspective stays natural), `zoom` times
   * enlarged, or a little less as the page scrolls up over it. */
  private applyView() {
    const [W, H] = [innerWidth, innerHeight]
    const { camera, centre } = this
    camera.zoom = this.zoom / (1 + 0.3 * this.recede)
    camera.setViewOffset(W, H, W / 2 - centre.x * W, H / 2 - centre.y * H, W, H)
    this.uniforms.uScale.value = (H * this.uniforms.uDpr.value * camera.zoom) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
  }
}
