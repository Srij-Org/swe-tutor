// Sound (Settings, off by default): a quiet ember crackle while Today is open, made on the spot with
// WebAudio (no sound files). Browsers allow sound only after you've clicked or pressed a key, so it
// starts with your first one. This browser only, like the theme.

const SOUND_KEY = 'tutor.sound'

export function soundOn(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === '1'
  } catch {
    return false
  }
}

export function setSound(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? '1' : '0')
  } catch {
    // applies for this visit only
  }
  window.dispatchEvent(new Event('tutor:sound'))
}

let ctx: AudioContext | null = null
let noise: AudioBuffer | null = null
let wanted = false
let timer = 0
let bed: { src: AudioBufferSourceNode; gain: GainNode } | null = null

function context(): AudioContext | null {
  if (ctx) return ctx
  const Ctx = typeof window !== 'undefined' ? window.AudioContext : undefined
  if (!Ctx) return null
  ctx = new Ctx()
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
  const data = noise.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  return ctx
}

/** A burst of filtered noise: the pop of a coal. */
function pop(c: AudioContext) {
  if (!noise) return
  const src = c.createBufferSource()
  src.buffer = noise
  const filter = c.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = 1200 + Math.random() * 3000
  filter.Q.value = 0.8
  const gain = c.createGain()
  const t = c.currentTime
  const len = 0.008 + Math.random() * 0.03
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(0.04 + Math.random() * 0.08, t + 0.002)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + len)
  src.connect(filter).connect(gain).connect(c.destination)
  src.start(t, Math.random() * 0.9, len + 0.01)
}

function begin() {
  const c = context()
  if (!c || bed) return
  void c.resume()
  // A low, soft bed of rumbling noise, and pops at random (a few a second).
  const src = c.createBufferSource()
  src.buffer = noise
  src.loop = true
  const low = c.createBiquadFilter()
  low.type = 'lowpass'
  low.frequency.value = 380
  const gain = c.createGain()
  gain.gain.value = 0.012
  src.connect(low).connect(gain).connect(c.destination)
  src.start()
  bed = { src, gain }
  const next = () => {
    if (!wanted) return
    pop(c)
    timer = window.setTimeout(next, 80 + Math.random() * 420)
  }
  next()
}

function end() {
  window.clearTimeout(timer)
  bed?.src.stop()
  bed = null
}

/** Unlock sound on the first click or key press (a browser rule), then play what's wanted. */
function unlock() {
  window.removeEventListener('pointerdown', unlock)
  window.removeEventListener('keydown', unlock)
  if (wanted) begin()
}

/** The crackle on (Today, with sound on) or off. Safe to call often. */
export function crackle(on: boolean) {
  wanted = on && soundOn() && !document.hidden
  if (!wanted) return end()
  if (ctx && ctx.state !== 'suspended') return begin()
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)
  if (ctx) begin() // resume() is allowed once the page has had a gesture
}
