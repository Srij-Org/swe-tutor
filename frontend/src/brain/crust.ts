// The brain's Molten look, drawn on the cortex as a surface (cortex.ts): obsidian, near-black volcanic glass,
// lit so each fold reads as a ridge, glowing along its creases where the learner knows the topics beneath.
// Light is rationed (most of the surface stays dark) and stops at orange: nothing here goes yellow, and
// nothing blooms. Still one pass, with no post-processing. Only scene.ts imports this (it pulls in
// three.js).

import * as THREE from 'three'
import { ARCH, type Cortex, type HeatField } from './cortex'
import { FOLD } from './folds'
import { BOOT_AT } from './framing'
import type { Vec3 } from './layout'

/** The boot's stages (framing.ts), so the crust keeps step with the checklist. */
const FORMS = BOOT_AT.cortex
const LIGHTS = BOOT_AT.recall
const FORMED = LIGHTS - 0.06

type Uniforms = Record<string, THREE.IUniform>

/** The lights, as you look at the brain: the main one above, to the left, a little in front; a long strip
 * overhead that draws a line of light along each fold; and embers behind, below and to the right, that catch
 * its edge. They stay there as the brain turns, so the folds always read. */
const LIGHT = new THREE.Vector3(-0.45, 0.7, 0.55).normalize()
const STRIP = new THREE.Vector3(-0.2, 0.72, 0.66).normalize()
const STRIP_ACROSS = new THREE.Vector3(0.12, -0.66, 0.74).normalize()
const EMBERS = new THREE.Vector3(0.55, -0.2, -0.6).normalize()
/** What it is made of, as it reaches the screen (0..1 for red, green and blue): the folds, and the wine red down
 * in the creases between them. */
const BODY: Vec3 = [0.03, 0.019, 0.02]
const CREASE: Vec3 = [0.17, 0.012, 0.02]
/** How far the light wraps round to the folds' shaded sides (0 hard, 1 soft). */
const SOFT = 0.15
/** The highlights along the folds: their colour, how thin they are (higher is thinner), and how much more it
 * mirrors where it turns away from you, as glass does. */
const SHINE: Vec3 = [0.8, 0.6, 0.52]
const THIN = 110
const GLASS = 0.8
/** The embers' light on its edge. */
const RIM: Vec3 = [1.1, 0.28, 0.05]
/** How deep the folds are lit as being: more than the surface is pressed in (cortex.ts), whose steps would show. */
const DEEP = 0.036
/** Seam colour stops here on the temperature ramp (orange), however hot the seam. */
const HOTTEST = 0.75

const f = (x: number) => x.toFixed(4)
const v3 = (v: THREE.Vector3 | Vec3) => `vec3(${(v instanceof THREE.Vector3 ? v.toArray() : v).map(f).join(', ')})`

/** Smoothstep that also runs backwards (a > b), a hash and gradient noise: no textures needed. */
export const NOISE_GLSL = /* glsl */ `
float sm(float a, float b, float t) {
  float x = clamp((t - a) / (b - a), 0.0, 1.0);
  return x * x * (3.0 - 2.0 * x);
}
vec3 h3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return -1.0 + 2.0 * fract((p.xxy + p.yxx) * p.zyx);
}
float gn(vec3 p) {
  vec3 i = floor(p);
  vec3 q = fract(p);
  vec3 u = q * q * (3.0 - 2.0 * q);
  return mix(
    mix(mix(dot(h3(i), q), dot(h3(i + vec3(1.0, 0.0, 0.0)), q - vec3(1.0, 0.0, 0.0)), u.x),
        mix(dot(h3(i + vec3(0.0, 1.0, 0.0)), q - vec3(0.0, 1.0, 0.0)), dot(h3(i + vec3(1.0, 1.0, 0.0)), q - vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(dot(h3(i + vec3(0.0, 0.0, 1.0)), q - vec3(0.0, 0.0, 1.0)), dot(h3(i + vec3(1.0, 0.0, 1.0)), q - vec3(1.0, 0.0, 1.0)), u.x),
        mix(dot(h3(i + vec3(0.0, 1.0, 1.0)), q - vec3(0.0, 1.0, 1.0)), dot(h3(i + vec3(1.0, 1.0, 1.0)), q - vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z);
}`

/** The learner's heat at a direction from the brain's centre (x: heat, y: how much of it is cooling, z: 1 in a region
 * brought forward, -1 elsewhere, or 0 where none is), read from the map the way cortex.ts writes it; and which
 * stretches of crease are alive there. The crust and the flames standing on it share these, so a flame only stands
 * on a seam that glows. */
const HEAT_GLSL = /* glsl */ `
uniform sampler2D uHeat;
uniform float uTime, uBoot;
vec3 heatAt(vec3 u) {
  vec2 uv = vec2(atan(u.x, u.z) / 6.2831853 + 0.5, acos(clamp(u.y, -1.0, 1.0)) / 3.14159265);
  vec3 h = texture2D(uHeat, uv).rgb;
  // (The seams light when the checklist reads "recall".)
  return vec3(h.x * sm(${f(LIGHTS)}, ${f(LIGHTS + 0.4)}, uBoot), h.y, clamp(h.z * 2.0 - 1.004, -1.0, 1.0));
}
// Slow waves of heat drifting over the cortex: the seams breathe.
float wave(vec3 u) {
  return 0.5 + 0.5 * gn(u * 2.3 + vec3(0.0, -uTime * 0.12, uTime * 0.07));
}
float patchy(vec3 u) {
  return 0.5 + 0.5 * gn(u * 2.7 + vec3(9.0, 2.0, 5.0));
}
float alive(float heat, float pn) {
  return sm(0.5 - 0.45 * heat, 0.66 - 0.3 * heat, pn + 0.08);
}`

/** Light by temperature, dark red through red to orange, toned as one colour: each channel on its
 * own would wash the hottest light out toward yellow. */
const GLOW_GLSL = /* glsl */ `
vec3 toned(vec3 e) {
  float mx = max(e.r, 1e-4);
  return e * ((1.0 - exp(-1.35 * mx)) / mx);
}
vec3 bb(float t) {
  vec3 c = mix(vec3(0.22, 0.015, 0.0), vec3(0.62, 0.07, 0.0), sm(0.0, 0.35, t));
  c = mix(c, vec3(1.0, 0.27, 0.02), sm(0.3, 0.6, t));
  return mix(c, vec3(1.0, 0.55, 0.12), sm(0.55, 0.85, t));
}
vec3 glow(float t) {
  return toned(bb(min(t, ${f(HOTTEST)})) * pow(max(t, 0.0), 1.5) * 2.7);
}`

/** The map the crust reads the learner's heat from; `fillHeat` (cortex.ts) writes into its data. */
export function heatTexture(field: HeatField): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(field.width * field.height * 4), field.width, field.height, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.wrapS = THREE.RepeatWrapping // round the brain
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

/** The crust: the cortex, in obsidian. */
export function crust(cortex: Cortex, uniforms: Uniforms): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(cortex.position, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(cortex.normal, 3))
  geo.setAttribute('aGrad', new THREE.BufferAttribute(cortex.grad, 3))
  geo.setAttribute('aFold', new THREE.BufferAttribute(cortex.fold, 1))
  geo.setAttribute('aRift', new THREE.BufferAttribute(cortex.rift, 1))
  geo.setIndex(new THREE.BufferAttribute(cortex.index, 1))
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      uniform vec3 uCentre;
      attribute vec3 aGrad; attribute float aFold, aRift;
      varying vec3 vPos, vN0, vGrad, vView; varying float vFold, vRift, vDeep;
      void main() {
        vPos = position;
        vFold = aFold;
        vRift = aRift;
        vN0 = normalMatrix * normal;
        vGrad = normalMatrix * aGrad;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = mv.xyz;
        vDeep = mv.z - (modelViewMatrix * vec4(uCentre, 1.0)).z; // nearer you than the brain's middle: above 0
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${NOISE_GLSL}
      ${HEAT_GLSL}
      ${GLOW_GLSL}
      uniform float uDepth, uGrain, uIgnite, uFocus;
      uniform vec3 uCentre, uBg;
      uniform vec4 uRip[4]; // a session's end: where each ripple starts (direction) and when (w, s after uIgnite's 0)
      varying vec3 vPos, vN0, vGrad, vView; varying float vFold, vRift, vDeep;

      void main() {
        vec3 u = normalize(vPos - uCentre);
        // The boot: the crust forms in patches, a burning edge spreading, before any heat shows.
        float forming = 1.0;
        if (uBoot < 0.999) {
          forming = (uBoot - ${f(FORMS)}) / ${f(FORMED - FORMS)} * 1.3 - 0.15 - (0.5 + 0.5 * gn(u * 3.3 + 17.0));
          if (forming < 0.0) discard;
        }

        vec3 heat = heatAt(u);
        float Hh = heat.x;
        float cooling = heat.y;
        float fore = max(heat.z, 0.0);
        float back = max(-heat.z, 0.0);
        // The fold: 0 in the crease, rising to 1 along its rounded top.
        float an = min(abs(vFold), 1.0);
        float hg = pow(an, ${f(ARCH)});
        // How far along the surface to its crease. (Where three creases meet the fold value barely climbs, and
        // read as a distance as it is they would melt into a blob.)
        float off = an / max(length(vGrad), ${f((0.3 * Math.PI) / FOLD)});
        vec3 n0 = normalize(vN0);
        vec3 n = normalize(n0 - ${f(DEEP * ARCH)} * pow(max(an, 0.05), ${f(ARCH - 1)}) * sign(vFold) * vGrad);

        // Seams: only some stretches are alive, wider and hotter the more is known beneath; a hot
        // core with a cooler edge. What is due for review narrows and dims.
        float Hb = pow(Hh, 0.75) * (0.72 + 0.5 * wave(u)); // (what is known a little shows as a dull red)
        float pn = patchy(u);
        float P = alive(Hh, pn);
        float w = 0.008 * (0.35 + 1.05 * Hh) * (0.6 + 0.9 * pn) * (1.0 - 0.35 * cooling);
        float m = 1.0 - sm(0.6 * w, w, off);
        float core = clamp(1.0 - off / w, 0.0, 1.0);
        float T = Hb * P * (0.38 + 0.52 * core) * m;
        // The great fissures, as rifts.
        T = max(T, 0.55 * Hb * sm(0.35, 0.85, vRift) * sm(0.1, 0.35, Hh) * (0.6 + 0.4 * core) * (1.0 - hg));

        // A session's end: from each topic just learned, a ripple of heat runs out along the creases.
        if (uIgnite > -5.0) for (int i = 0; i < 4; i++) {
          float t = uIgnite - uRip[i].w;
          if (t < 0.0 || t > 2.2) continue;
          float d = acos(clamp(dot(u, uRip[i].xyz), -1.0, 1.0));
          float band = exp(-pow((d - t * 0.7) / 0.06, 2.0)) * (1.0 - t / 2.2);
          T = max(T, 0.72 * band * (1.0 - sm(0.0, 0.022, off)));
        }
        T *= (1.0 - 0.3 * cooling) * (1.0 - 0.35 * uFocus * (1.0 - fore)); // (and dimmer while some topics are brought forward)
        T *= 1.0 + 0.3 * fore - 0.6 * back;

        // The material: its body lit from above and to the left, darkest down in the creases.
        vec3 eye = -normalize(vView);
        float open = 0.12 + 0.88 * sm(0.0, 0.85, hg); // how much light finds its way down here
        float key = max((dot(n, ${v3(LIGHT)}) + ${f(SOFT)}) / ${f(1 + SOFT)}, 0.0);
        vec3 body = mix(${v3(CREASE)}, ${v3(BODY)}, sm(0.05, 0.7, hg));
        vec3 lit = body * (0.22 + 1.9 * key) * open;
        // Its highlights: the main light, and the strip overhead as a line along each fold. They widen and dim
        // where the surface turns quickly from one pixel to the next, or they would glitter (most of all when small).
        vec3 r = reflect(-eye, n);
        vec3 turn = fwidth(n);
        float calm = 1.0 / (1.0 + ${f(THIN)} * 0.6 * dot(turn, turn));
        float thin = ${f(THIN)} * calm;
        float across = dot(r, ${v3(STRIP_ACROSS)});
        float shine = 0.55 * exp(thin * (dot(r, ${v3(LIGHT)}) - 1.0));
        shine += 0.6 * exp(-thin * across * across) * sm(0.1, 0.8, dot(r, ${v3(STRIP)}));
        shine *= sqrt(calm) * (1.0 + ${f(4 * GLASS)} * pow(1.0 - max(dot(n, eye), 0.0), 4.0));
        lit += ${v3(SHINE)} * shine * open * open;
        // Embers behind it: its edge, and the far sides of the folds there, catch their light.
        float edge = 1.0 - max(dot(n0, eye), 0.0);
        lit += ${v3(RIM)} * pow(edge, 2.4) * sm(-0.35, 0.85, dot(n, ${v3(EMBERS)})) * open;
        // Heat climbs the walls beside a seam, farther up the more is known here.
        lit += bb(0.4) * Hb * Hb * P * 0.3 * exp(-max(off - w, 0.0) / (0.005 + 0.016 * Hb * Hb)) * (1.0 - m) * (1.0 - 0.6 * cooling);
        // A region brought forward shows even where nothing is known: its folds warm through, and the rest goes dark.
        lit = lit * (1.0 - 0.55 * back) + bb(0.3) * fore * (0.1 + 0.3 * key) * open;
        vec3 col = (1.0 - exp(-1.35 * lit)) * (1.0 - 0.9 * m) + glow(T);
        if (uBoot < 0.999) col += glow(0.62) * sm(0.07, 0.0, forming);

        // Depth: what is farther off than the brain's middle sinks toward the page.
        col = mix(col, uBg, uDepth * 0.5 * sm(0.05, -0.8, vDeep));
        // Grain: enough to keep the dark gradients from banding; a touch more with atmosphere on.
        col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * (0.0035 + 0.008 * uGrain);
        gl_FragColor = vec4(col, 1.0);
      }`,
  })
  return new THREE.Mesh(geo, mat)
}

/** Small flames standing on the hottest seams: a quad at each crease point, facing you and rising
 * straight up, cut to tongues by noise that scrolls upward through all of them at once (so
 * neighbours join into one flickering fringe). They take the brighter of themselves and what is
 * behind rather than adding to it, and are never as bright as a seam, so they only show above one.
 * On a small brain they would be specks, so there are none. */
export function licks(cortex: Cortex, uniforms: Uniforms): THREE.Mesh {
  const count = cortex.seams.length / 6
  const at = new Float32Array(count * 3)
  const out = new Float32Array(count * 3)
  const seed = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    at.set(cortex.seams.subarray(i * 6, i * 6 + 3), i * 3)
    out.set(cortex.seams.subarray(i * 6 + 3, i * 6 + 6), i * 3)
    seed[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1
    if (seed[i] < 0) seed[i] += 1
  }
  const geo = new THREE.InstancedBufferGeometry()
  geo.instanceCount = count
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3))
  geo.setIndex([0, 1, 2, 0, 2, 3])
  geo.setAttribute('aSeam', new THREE.InstancedBufferAttribute(at, 3))
  geo.setAttribute('aOut', new THREE.InstancedBufferAttribute(out, 3))
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1))
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: /* glsl */ `
      ${NOISE_GLSL}
      ${HEAT_GLSL}
      uniform vec3 uCentre; uniform float uScale, uDpr;
      attribute vec3 aSeam, aOut; attribute float aSeed;
      varying vec2 vQuad; varying vec3 vObj; varying float vPower;
      void main() {
        vec3 u = normalize(aSeam - uCentre);
        vec3 heat = heatAt(u);
        float Hb = heat.x * (0.72 + 0.5 * wave(u));
        float wide = 0.026 * uScale / uDpr / -(modelViewMatrix * vec4(aSeam, 1.0)).z; // on the window, in CSS px
        vPower = sm(0.25, 0.8, Hb * Hb * alive(heat.x, patchy(u)) * (1.0 - 0.6 * heat.y)) * sm(5.0, 9.0, wide) * (1.0 - 0.7 * max(-heat.z, 0.0));
        float lit = step(0.01, vPower); // a cold seam's quad collapses to nothing
        // In the brain's own frame: straight up in the world, and across your view.
        mat3 turn = transpose(mat3(modelMatrix));
        vec3 up = turn * vec3(0.0, 1.0, 0.0);
        vec3 eye = turn * (cameraPosition - modelMatrix[3].xyz) - aSeam;
        vec3 across = normalize(cross(up, eye) + vec3(1e-5, 0.0, 0.0)); // (still a direction seen from straight above)
        // Smaller than the gap between creases, so a lick is a tongue, not a flake.
        float tall = 0.046 * (0.5 + 0.5 * vPower) * (0.6 + 0.8 * aSeed);
        vec3 p = aSeam + aOut * 0.003 + (across * position.x * 0.013 + up * position.y * tall) * lit;
        vQuad = position.xy;
        vObj = p;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        // Judged a little nearer than it is, so the folds either side of its crease do not swallow it.
        vec4 nearer = projectionMatrix * (mv + vec4(0.0, 0.0, 0.02, 0.0));
        gl_Position.z = nearer.z / nearer.w * gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      ${NOISE_GLSL}
      ${GLOW_GLSL}
      uniform float uTime;
      varying vec2 vQuad; varying vec3 vObj; varying float vPower;
      float rising(vec3 p) {
        p.y -= uTime * 1.6;
        return 0.5 + 0.8 * gn(p + 1.3 * vec3(gn(p * 0.55), gn(p * 0.55 + vec3(5.2, 1.3, 2.8)), 0.0));
      }
      void main() {
        float h = vQuad.y; // height above the seam
        float fk = (1.0 - h) * (1.0 - vQuad.x * vQuad.x) * vPower;
        if (fk < 0.02) discard;
        float v = fk * sm(0.3 + 0.4 * h, 0.75 + 0.35 * h, rising(vObj * vec3(75.0, 48.0, 75.0)));
        vec3 c = toned(mix(vec3(0.62, 0.07, 0.0), vec3(1.0, 0.27, 0.02), sm(0.15, 0.6, v)) * sm(0.0, 0.3, v) * (0.3 + 1.1 * v));
        if (c.r < 0.004) discard;
        gl_FragColor = vec4(c, 1.0);
      }`,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false // its bounds are one quad's, not the brain's
  mesh.renderOrder = 2
  return mesh
}

/** Atmosphere: a faint warm haze round the brain, stronger the more of it is hot. It sits at the
 * brain's middle, so the brain itself hides the part behind it and only the air around it shows. */
export function haze(uniforms: Uniforms): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform vec3 uCentre;
      varying vec2 vQuad;
      void main() {
        vQuad = position.xy;
        vec4 mv = modelViewMatrix * vec4(uCentre, 1.0);
        mv.xy += position.xy * 2.6;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uMean, uBoot;
      varying vec2 vQuad;
      void main() {
        float r = length(vQuad);
        float a = (0.02 + 0.1 * uMean) * exp(-r * r * 5.5) * (1.0 - smoothstep(0.75, 1.0, r)) * smoothstep(0.6, 1.0, uBoot);
        vec3 c = vec3(1.0, 0.36, 0.13) * a;
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.004 * step(0.002, a);
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat)
  mesh.frustumCulled = false
  mesh.renderOrder = -1
  return mesh
}

/** Depth: a few embers adrift in the air round the brain, sharp at the brain's own distance and soft
 * discs (out of focus) nearer you or farther off, so the brain sits in a space rather than on a card. */
export function adrift(uniforms: Uniforms, rand: () => number, count = 46): THREE.Points {
  const pos = new Float32Array(count * 3)
  const seed = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2
    const y = rand() * 2 - 1
    const s = Math.sqrt(1 - y * y)
    const r = 1.25 + 1.3 * rand()
    pos.set([s * Math.cos(a) * r, y * r * 0.75, s * Math.sin(a) * r], i * 3)
    seed[i] = rand()
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime, uScale, uDpr, uBoot; uniform vec3 uCentre;
      attribute float aSeed;
      varying float vAlpha, vSoft;
      void main() {
        vec3 p = position + 0.07 * vec3(sin(uTime * 0.11 + aSeed * 40.0), sin(uTime * 0.09 + aSeed * 23.0), cos(uTime * 0.07 + aSeed * 31.0));
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float blur = abs(mv.z - (modelViewMatrix * vec4(uCentre, 1.0)).z);
        float wide = (0.006 + 0.045 * blur) * uScale / -mv.z;
        float px = clamp(wide, 2.0 * uDpr, 64.0 * uDpr);
        gl_PointSize = px;
        gl_Position = projectionMatrix * mv;
        // The same light spread over a wider disc is fainter; and one drawn larger than it is (round a small
        // brain) fades instead of standing out.
        float css = px / uDpr;
        vAlpha = (0.2 + 0.5 * aSeed) * min(1.0, 9.0 / (css * css)) * min(1.0, pow(uScale / -mv.z / uDpr / 260.0, 2.0)) * smoothstep(0.7, 1.0, uBoot);
        vSoft = clamp(css / 24.0, 0.08, 0.45);
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlpha, vSoft;
      void main() {
        float a = 1.0 - smoothstep(0.5 - vSoft, 0.5, length(gl_PointCoord - 0.5));
        if (a * vAlpha < 0.002) discard;
        gl_FragColor = vec4(vec3(1.0, 0.44, 0.16) * a * vAlpha, 1.0);
      }`,
  })
  const pts = new THREE.Points(geo, mat)
  pts.frustumCulled = false
  pts.renderOrder = 2
  return pts
}
