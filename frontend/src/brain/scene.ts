// The ember brain, drawn with three.js behind the Mac's pages (BrainStage). Kept cheap: one render
// pass and no post-processing (each point sprite carries its own glow), a few thousand points,
// filaments only for a selected chain, 30 fps while nothing moves the camera, a still frame after
// 20 s idle and nothing at all while the window is hidden. The topics themselves trace the brain;
// a hidden copy of its surface only hides what is behind and leaves a faint silhouette.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  cerebellum,
  cerebrumNormal,
  gyri,
  HEMI_CENTRE,
  lobeOf,
  seeded,
  sphereDir,
  stem,
  surface,
  type Brain,
  type BrainEdgeRef,
  type Vec3,
} from './layout'

/** What the brain needs to know about a topic: how hot it is, how deep, and whether it is ready. */
export type Heat = { heat: number; edge: number; state: string }

/** The heat ramp, read from the page's tokens (--heat-0..6 in index.css) so there is one source. */
function readRamp(): string[] {
  const css = getComputedStyle(document.documentElement)
  const fallback = ['#3a322e', '#5c1d10', '#a3290f', '#e8501c', '#ff8a2b', '#ffc56e', '#fff1dc']
  return fallback.map((f, i) => css.getPropertyValue(`--heat-${i}`).trim() || f)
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

const TISSUE = 2000 // cerebrum dust: a bed of faint coals under the embers
const CEREBELLUM = 300
const STEM = 120
const EMBERS = 450
const SPARKS = 480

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
  private uniforms = {
    uTime: { value: 0 },
    uBoot: { value: 1 },
    uScale: { value: 1000 },
    uDpr: { value: 1 },
    uPointer: { value: new THREE.Vector3(99, 99, 99) },
    uIgnite: { value: -10 },
    uFocus: { value: 0 },
    uRamp: { value: readRamp().map(srgb) },
    uGhost: { value: srgb('#3d3532') },
    uReady: { value: srgb('#8a3f22') },
    uAsh: { value: srgb('#2e2724') },
    uRim: { value: srgb('#241a16') },
  }
  private topicGeo = new THREE.BufferGeometry()
  private tissueGeo = new THREE.BufferGeometry()
  private emberGeo = new THREE.BufferGeometry()
  private sparkGeo = new THREE.BufferGeometry()
  private fibres: THREE.LineSegments | null = null
  private fibreMat: THREE.ShaderMaterial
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

  constructor(canvas: HTMLCanvasElement, brain: Brain, heats: Map<string, Heat>, edges: BrainEdgeRef[]) {
    this.brain = brain
    this.edges = edges
    // Points need no multisampling, and soft sprites hide aliasing anyway. The clear colour is the
    // page's own background, so the canvas reads as the page.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
    this.renderer.setClearColor(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#0d0b0a')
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
    this.buildEmbers()
    this.buildSparks()
    this.buildSurface()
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

  // ------------------------------------------------------------------ geometry

  /** The surface dust: an ash shell, denser on the fold ridges, warmed by the topics underneath;
   * then the cerebellum and brainstem, which hold no topics and stay ash. */
  private buildTissue() {
    const rand = seeded(7)
    const N = TISSUE + CEREBELLUM + STEM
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
    const put = (i: number, p: Vec3, n: Vec3, s: number) => {
      pos.set(p, i * 3)
      nrm.set(n, i * 3)
      const far = sphereDir(rand)
      const R = 2.6 + 2 * rand()
      start.set([far[0] * R, far[1] * R, far[2] * R], i * 3)
      size[i] = s
      seed[i] = rand()
    }
    for (let i = 0; i < TISSUE; i++) {
      const side = rand() < 0.5 ? -1 : 1
      let d = sphereDir(rand)
      // Points gather on the ridges of the folds, so the furrows read as darker lines.
      for (let tries = 0; tries < 6 && rand() > 0.3 + 9 * Math.max(0, gyri(d, side) + 0.02); tries++) d = sphereDir(rand)
      const s = surface(d, side)
      const c: Vec3 = [side * HEMI_CENTRE, 0.05, 0]
      const r = 0.995 + 0.025 * rand()
      const p: Vec3 = [c[0] + (s[0] - c[0]) * r, c[1] + (s[1] - c[1]) * r, c[2] + (s[2] - c[2]) * r]
      put(i, p, cerebrumNormal(p, side), 0.016 + 0.008 * rand())
      const near = slot.get(`${side}:${lobeOf(d, side)}`) ?? []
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
    for (let i = TISSUE; i < TISSUE + CEREBELLUM; i++) {
      let d = sphereDir(rand)
      // Folia: keep points on alternate bands, so the cerebellum reads as finely striped.
      for (let tries = 0; tries < 8 && Math.sin(d[1] * 40) < 0.1; tries++) d = sphereDir(rand)
      const { p, n } = cerebellum(d, rand() < 0.5 ? -1 : 1)
      put(i, p, n, 0.014 + 0.006 * rand())
      this.tissueLink.push({ topic: -1, factor: 0 })
    }
    for (let i = TISSUE + CEREBELLUM; i < N; i++) {
      const { p, n } = stem(rand(), rand() * Math.PI * 2)
      put(i, p, n, 0.014 + 0.006 * rand())
      this.tissueLink.push({ topic: -1, factor: 0 })
    }
    this.tissueGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.tissueGeo.setAttribute('aNormal', new THREE.BufferAttribute(nrm, 3))
    this.tissueGeo.setAttribute('aStart', new THREE.BufferAttribute(start, 3))
    this.tissueGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    this.tissueGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    this.tissueGeo.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.tissueGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.tissueGeo.setAttribute('aDim', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.group.add(new THREE.Points(this.tissueGeo, this.pointMaterial()))
  }

  /** A hidden copy of the brain's surface: it writes depth, so dust and rising embers behind it are
   * hidden, and lights only a faint rim, so the shape is there without being drawn. */
  private buildSurface() {
    // A grid over (u, v) mapped through the shape functions, set just inside the surface.
    const grid = (nu: number, nv: number, at: (u: number, v: number) => Vec3) => {
      const pos: number[] = []
      const idx: number[] = []
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) pos.push(...at(i / nu, j / nv))
      for (let i = 0; i < nu; i++)
        for (let j = 0; j < nv; j++) {
          const a = i * (nv + 1) + j
          const b = a + nv + 1
          idx.push(a, b, a + 1, b, b + 1, a + 1)
        }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      g.setIndex(idx)
      g.computeVertexNormals()
      return g
    }
    const polar = (u: number, v: number): Vec3 => {
      const p = u * Math.PI
      const a = v * Math.PI * 2
      return [Math.sin(p) * Math.cos(a), Math.sin(p) * Math.sin(a), Math.cos(p)]
    }
    const inset = (q: Vec3, c: Vec3, k: number): Vec3 => [c[0] + (q[0] - c[0]) * k, c[1] + (q[1] - c[1]) * k, c[2] + (q[2] - c[2]) * k]
    const rimMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec3 vN, vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uRim; uniform float uBoot; varying vec3 vN, vV;
        void main() {
          float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 3.5);
          gl_FragColor = vec4(uRim * f * smoothstep(0.7, 1.0, uBoot), 1.0);
        }`,
    })
    for (const side of [-1, 1]) {
      const c: Vec3 = [side * HEMI_CENTRE, 0.05, 0]
      this.group.add(new THREE.Mesh(grid(90, 120, (u, v) => inset(surface(polar(u, v), side), c, 0.985)), rimMat))
      const cc = cerebellum([0, 0, 0], side).p
      this.group.add(new THREE.Mesh(grid(30, 48, (u, v) => inset(cerebellum(polar(u, v), side).p, cc, 0.97)), rimMat))
    }
    this.group.add(
      new THREE.Mesh(
        grid(20, 24, (u, v) => {
          const { p, n } = stem(u, v * Math.PI * 2)
          return [p[0] - n[0] * 0.01, p[1], p[2] - n[2] * 0.01]
        }),
        rimMat,
      ),
    )
  }

  private buildTopics(): THREE.Points {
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
    this.topicGeo.setAttribute('aNormal', new THREE.BufferAttribute(new Float32Array(N * 3).fill(1), 3))
    this.topicGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.topicGeo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1))
    this.topicGeo.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.topicGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.topicGeo.setAttribute('aDim', new THREE.BufferAttribute(new Float32Array(N), 1))
    const pts = new THREE.Points(this.topicGeo, this.pointMaterial())
    pts.material.depthTest = false // the data shows through the surface
    pts.renderOrder = 3
    this.group.add(pts)
    return pts
  }

  private buildEmbers() {
    const rand = seeded(23)
    const N = EMBERS
    this.emberGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    this.emberGeo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(N), 1))
    this.emberGeo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1))
    this.emberGeo.setAttribute('aSpeed', new THREE.BufferAttribute(Float32Array.from({ length: N }, () => 0.08 + 0.14 * rand()), 1))
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uTime, uScale, uBoot; uniform vec3 uPointer;
        attribute float aHeat, aSeed, aSpeed;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float life = fract(uTime * aSpeed + aSeed);
          vec3 p = position;
          p.y += life * 0.75;
          p.x += sin(uTime * 0.9 + aSeed * 31.0) * 0.06 * life + sin(life * 7.0 + aSeed * 10.0) * 0.015;
          p.z += cos(uTime * 0.7 + aSeed * 17.0) * 0.06 * life;
          vec3 dp = p - uPointer;
          p += normalize(dp + 1e-5) * 0.16 * smoothstep(0.45, 0.0, length(dp));
          float on = smoothstep(0.85, 1.0, uBoot);
          vAlpha = aHeat * smoothstep(0.0, 0.08, life) * (1.0 - life) * on;
          vColor = ramp(clamp(aHeat * 1.15 - life * 0.4, 0.0, 1.0));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = 0.045 * uScale * (1.0 - life * 0.5) / -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float r = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.18, 0.0, r) + 0.4 * pow(smoothstep(0.5, 0.0, r), 3.0);
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = vec4(vColor * a * vAlpha * 1.8, 1.0);
        }`,
    })
    this.group.add(new THREE.Points(this.emberGeo, mat))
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
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uIgnite, uScale; attribute vec3 aVel; attribute float aDelay;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float t = uIgnite - aDelay;
          float life = clamp(t / 1.7, 0.0, 1.0);
          vec3 p = position + aVel * (t + 0.04) + vec3(0.0, -0.35, 0.0) * t * t;
          vAlpha = step(0.0, t) * (1.0 - life);
          vColor = ramp(1.0 - life * 0.55);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = 0.03 * uScale * (1.0 - life * 0.6) / -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float r = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.14, 0.0, r) + 0.3 * pow(smoothstep(0.5, 0.0, r), 3.0);
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
        }`,
    })
    mat.depthTest = false
    this.group.add(new THREE.Points(this.sparkGeo, mat))
  }

  private fibreMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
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
        uniform float uTime; varying float vT;
        void main() {
          float d = vT - fract(uTime * 0.45);
          float pulse = exp(-d * d * 90.0);
          gl_FragColor = vec4(ramp(0.62 + 0.38 * pulse) * (0.3 + 1.1 * pulse), 1.0);
        }`,
    })
  }

  /** Tissue and topic points share one shader; `aKind` picks the look (0 dust, 1 lit, 2 not started, 3 ready). */
  private pointMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${RAMP_GLSL}
        uniform float uTime, uBoot, uScale, uDpr, uFocus; uniform vec3 uPointer, uGhost, uReady, uAsh;
        attribute vec3 aStart, aNormal; attribute float aHeat, aSize, aKind, aSeed, aDim;
        varying vec3 vColor; varying float vAlpha, vKind, vHeat, vSeed, vFlick;
        void main() {
          float b = clamp((uBoot - aSeed * 0.35) / 0.65, 0.0, 1.0);
          b = 1.0 - pow(1.0 - b, 3.0);
          vec3 p = mix(aStart, position, b);
          // Rim light: tissue facing sideways to the camera brightens, outlining the brain.
          vec3 n = normalize(normalMatrix * aNormal);
          float rim = pow(1.0 - abs(n.z), 2.0);
          vec3 dp = p - uPointer;
          p += normalize(dp + 1e-5) * 0.035 * smoothstep(0.3, 0.0, length(dp)) * (aKind < 0.5 ? 1.0 : 0.0);
          float h = aHeat;
          float flick = h > 0.82 ? 0.8 + 0.2 * sin(uTime * (2.5 + aSeed * 4.0) + aSeed * 20.0) : 1.0;
          vKind = aKind;
          vHeat = h;
          vSeed = aSeed;
          vFlick = 1.0;
          float grow = 1.0;
          if (aKind > 2.5) {
            vColor = uReady; // ready to start: a dim warm speck
            vAlpha = 0.85;
          } else if (aKind > 1.5) {
            vColor = uGhost; // not started: a dark speck, no outline
            vAlpha = 0.7;
          } else if (aKind > 0.5) {
            // An ember: each breathes on its own slow, uneven rhythm.
            vFlick = 0.84 + 0.1 * sin(uTime * (1.1 + aSeed * 1.6) + aSeed * 40.0) + 0.06 * sin(uTime * (3.3 + aSeed * 2.1) + aSeed * 17.0);
            vAlpha = 1.0;
            grow = 1.0 + 0.5 * h;
          } else {
            // Dust is a faint bed under the embers: small, never swelling into a haze round them.
            float warm = smoothstep(0.03, 0.2, h);
            vColor = mix(uAsh * (1.0 + 0.4 * rim), ramp(h * 0.8) * (1.0 + 0.4 * rim), warm) * flick;
            vAlpha = mix(0.5, 0.3 + 0.4 * h, warm);
            grow = mix(0.55, 0.8, warm);
          }
          vAlpha *= b * (1.0 - 0.8 * uFocus * aDim); // out of focus: dimmed, still in place
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * uScale * grow / -mv.z;
          // An ember stays an ember: never a speck from afar, never a coin up close.
          if (aKind > 0.5 && aKind < 1.5) gl_PointSize = clamp(gl_PointSize, 14.0 * uDpr, 26.0 * uDpr);
        }`,
      fragmentShader: /* glsl */ `
        ${RAMP_GLSL}
        varying vec3 vColor; varying float vAlpha, vKind, vHeat, vSeed, vFlick;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float r = length(c);
          if (vKind > 0.5 && vKind < 1.5) {
            // An ember: an uneven coal with a clean edge (so neighbours stay apart), white-hot to
            // yellow at the core, orange-red at the rim, and a faint red glow round it.
            float ang = atan(c.y, c.x);
            float rr = r * (1.0 + 0.08 * sin(ang * 3.0 + vSeed * 30.0) + 0.05 * sin(ang * 5.0 + vSeed * 11.0));
            float body = 1.0 - smoothstep(0.23, 0.28, rr);
            float halo = 0.34 * pow(1.0 - smoothstep(0.0, 0.5, r), 3.0);
            vec3 core = ramp(min(1.0, vHeat * 0.9 + 0.45));
            vec3 rim = ramp(max(0.2, vHeat * 0.7));
            vec3 col = mix(rim, core, smoothstep(0.22, 0.02, rr)) * body + ramp(max(0.15, vHeat * 0.5)) * halo;
            if (body + halo < 0.01) discard;
            gl_FragColor = vec4(col * 1.3 * vFlick * vAlpha, 1.0);
            return;
          }
          float a = smoothstep(0.5, 0.12, r);
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
        }`,
    })
  }

  // ------------------------------------------------------------------ state

  /** Push the learner's heat into the buffers (tissue warms with its nearest topic and its lobe). */
  applyHeat(override?: Map<string, number>, reseedEmbers = true) {
    const heat = this.ids.map((id) => override?.get(id) ?? this.heats.get(id)?.heat ?? 0)
    const lobeSum = new Map<string, [number, number]>()
    this.brain.placed.forEach((p, i) => {
      const k = `${p.side}:${p.lobe}`
      const [s, n] = lobeSum.get(k) ?? [0, 0]
      lobeSum.set(k, [s + heat[i], n + 1])
    })
    const topicHeat = this.topicGeo.getAttribute('aHeat') as THREE.BufferAttribute
    const kind = this.topicGeo.getAttribute('aKind') as THREE.BufferAttribute
    const size = this.topicGeo.getAttribute('aSize') as THREE.BufferAttribute
    this.ids.forEach((id, i) => {
      const s = this.heats.get(id)
      const h = heat[i]
      topicHeat.setX(i, h)
      const lit = (s?.edge ?? 0) > 0 || s?.state === 'learning' || h > 0.01
      kind.setX(i, lit ? 1 : s?.state === 'frontier' ? 3 : 2)
      size.setX(i, lit ? 0.05 : s?.state === 'frontier' ? 0.03 : 0.022)
    })
    topicHeat.needsUpdate = kind.needsUpdate = size.needsUpdate = true

    const tissue = this.tissueGeo.getAttribute('aHeat') as THREE.BufferAttribute
    this.tissueLink.forEach((l, i) => {
      if (l.topic < 0) return tissue.setX(i, 0)
      const p = this.brain.placed[l.topic]
      const [s, n] = lobeSum.get(`${p.side}:${p.lobe}`) ?? [0, 1]
      tissue.setX(i, l.factor * (0.6 * heat[l.topic] + 0.6 * (s / n)))
    })
    tissue.needsUpdate = true


    if (reseedEmbers) {
      // Embers rise from what is hot: each particle picks a source weighted by heat.
      const w = heat.map((h) => Math.max(0, h - 0.22) ** 1.5)
      const total = w.reduce((a, b) => a + b, 0)
      const ePos = this.emberGeo.getAttribute('position') as THREE.BufferAttribute
      const eHeat = this.emberGeo.getAttribute('aHeat') as THREE.BufferAttribute
      const rand = seeded(5)
      for (let i = 0; i < ePos.count; i++) {
        let pick = -1
        if (total > 0) {
          let r = rand() * total
          for (let j = 0; j < w.length; j++)
            if ((r -= w[j]) <= 0) {
              pick = j
              break
            }
        }
        const src = pick >= 0 ? this.brain.placed[pick].pos : ([0, -9, 0] as Vec3)
        ePos.setXYZ(i, src[0] + (rand() - 0.5) * 0.06, src[1] + (rand() - 0.5) * 0.04, src[2] + (rand() - 0.5) * 0.06)
        eHeat.setX(i, pick >= 0 ? heat[pick] : 0)
      }
      ePos.needsUpdate = eHeat.needsUpdate = true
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
    const chain = new Set<string>()
    if (!id) {
      this.wake()
      return chain
    }
    const pre = new Map<string, string[]>()
    for (const e of this.edges) pre.set(e.to, [...(pre.get(e.to) ?? []), e.from])
    const walk = (x: string) => {
      if (chain.has(x)) return
      chain.add(x)
      for (const p of pre.get(x) ?? []) walk(p)
    }
    walk(id)
    const needs = new Set(chain) // the topic and everything under it
    for (const e of this.edges) if (e.from === id) chain.add(e.to)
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
    this.uniforms.uIgnite.value = 0
    const flare = new Map<string, number>()
    ids.forEach((id) => flare.set(id, 0))
    this.tween(
      0,
      1,
      2200,
      (t) => {
        ids.forEach((id, n) => {
          const settle = this.heats.get(id)?.heat ?? 0.6
          const local = Math.min(1, Math.max(0, (t * 2200 - n * 450) / 1300))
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
    this.renderer.dispose()
  }

  // ------------------------------------------------------------------ camera

  /** Camera distance: size follows window height, but the figure (head about 2.5 units wide, the brain
   * with its cerebellum about 2.1, plus room for the cursor tilt) must also fit the width either side of where it is centred. */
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
    const from = this.centre.clone()
    const to = f.mode === 'orbit' ? new THREE.Vector2(0.5, 0.5) : new THREE.Vector2(f.centreX, f.centreY ?? 0.5)
    const glide = (t: number) => {
      this.centre.lerpVectors(from, to, ease(t))
      this.applyView()
    }
    if (animate) this.tween(0, 1, 900, glide, undefined, 'centre')
    else this.centre.copy(to)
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

  /** Back out to the whole brain (the Map's Esc). */
  home(animate = true) {
    if (this.framing.mode !== 'orbit') return
    this.flyCamera(this.camera.position.clone(), this.orbitHome(), new THREE.Vector3(), animate ? 900 : 0)
  }

  /** Fly round to look at a topic from just outside the brain; turning then circles it. */
  flyTo(id: string, animate = true) {
    const p = this.brain.byId.get(id)
    if (!p) return
    const world = new THREE.Vector3(...p.pos).applyMatrix4(this.group.matrixWorld)
    const out = world.clone().normalize().multiplyScalar(0.9).add(new THREE.Vector3(0, 0.25, 0))
    const end = world.clone().add(out.lengthSq() > 0 ? out.setLength(2.4) : new THREE.Vector3(0, 0.5, 2.3))
    this.flyCamera(this.camera.position.clone(), end, world, animate ? 1100 : 0)
  }

  /** Fly round to face a track's lobe, near enough to tell its topics apart. */
  flyToLobe(track: string, animate = true) {
    const v = this.lobeView(track)
    if (v) this.flyCamera(this.camera.position.clone(), v.pos, v.look, animate ? 1100 : 0)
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
    return p ? this.toScreen(p.pos, [p.side * HEMI_CENTRE, 0.05, 0]) : null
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
    this.tweens = this.tweens.filter((t) => {
      const k = Math.min(1, (performance.now() - t.start) / t.ms)
      t.set(t.from + (t.to - t.from) * k)
      if (k >= 1) t.done?.()
      return k < 1
    })
    if (this.framing.mode === 'side') {
      this.tilt.lerp(this.tiltTarget, this.live ? 0.08 : 1)
      this.group.rotation.set(this.tilt.x + (this.framing.tilt ?? 0), this.tilt.y, 0)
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
    const dpr = Math.min(devicePixelRatio, 1.5)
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

/** A point just outside a track's lobe, and its hemisphere's centre (for facing tests). */
export const lobeAnchor = (brain: Brain, track: string): { pos: Vec3; centre: Vec3 } => {
  const ps = brain.placed.filter((p) => p.track === track)
  const c = ps.reduce<Vec3>((a, p) => [a[0] + p.pos[0], a[1] + p.pos[1], a[2] + p.pos[2]], [0, 0, 0])
  const n = Math.max(1, ps.length)
  const side = ps[0]?.side ?? 1
  const m: Vec3 = [c[0] / n, c[1] / n, c[2] / n]
  const o: Vec3 = [side * HEMI_CENTRE, 0.05, 0]
  const pos: Vec3 = [o[0] + (m[0] - o[0]) * 1.45, o[1] + (m[1] - o[1]) * 1.45, o[2] + (m[2] - o[2]) * 1.45]
  return { pos, centre: o }
}
