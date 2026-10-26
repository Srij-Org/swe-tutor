// The redesign's logic: what the session's light answers to, numbers that count up, colour mixing,
// and the still fallbacks where the GPU light can't run (jsdom has no WebGPU).
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Ambience, liveMotion } from './Ambience'
import { mix } from './AmbientShader'
import { signalAnswer, SessionLight, type Pulse } from './SessionLight'
import { CountUpText } from './ui'

function heard() {
  const pulses: Omit<Pulse, 'id'>[] = []
  const on = (e: Event) => pulses.push((e as CustomEvent).detail)
  window.addEventListener('tutor:light', on)
  return { pulses, stop: () => window.removeEventListener('tutor:light', on) }
}

describe('the session light answers to verdicts', () => {
  it('glows for a right answer, brighter when certain; warm for a miss', () => {
    const { pulses, stop } = heard()
    signalAnswer(1, 2)
    signalAnswer(0.9, 4)
    signalAnswer(0.3, 3)
    stop()
    expect(pulses).toEqual([
      { kind: 'right', strength: 1 },
      { kind: 'right', strength: 1.5 },
      { kind: 'wrong', strength: 1 },
    ])
  })

  it("stays still for \"I don't know\" and questions held back until after the lesson", () => {
    const { pulses, stop } = heard()
    signalAnswer(0, null)
    signalAnswer(null, 3)
    stop()
    expect(pulses).toEqual([])
  })
})

describe('without WebGPU', () => {
  afterEach(() => vi.restoreAllMocks())

  it('the light is still, and nothing loads the shader library', () => {
    expect(liveMotion()).toBe(false)
    const { container } = render(<Ambience tone="sky" />)
    expect(container.querySelector('.ambience-still')).not.toBeNull()
    expect(container.querySelector('canvas')).toBeNull()
  })

  it('an answer still flashes its colour', () => {
    const { container } = render(<SessionLight />)
    signalAnswer(1, 4)
    return vi.waitFor(() => expect(container.querySelector('.session-flash-right')).not.toBeNull())
  })
})

describe('CountUpText', () => {
  it('ends on the text as given, keeping decimals and the words around the number', async () => {
    render(
      <p>
        <CountUpText text="12.5 h this week" ms={10} />
      </p>,
    )
    expect(await screen.findByText('12.5 h this week')).toBeTruthy()
  })

  it('leaves text without a number alone', () => {
    render(
      <p>
        <CountUpText text="none yet" />
      </p>,
    )
    expect(screen.getByText('none yet')).toBeTruthy()
  })
})

describe('mix', () => {
  it('blends two colours', () => {
    expect(mix('#000000', '#ffffff', 0)).toBe('#000000')
    expect(mix('#000000', '#ffffff', 1)).toBe('#ffffff')
    expect(mix('#000000', '#ff8800', 0.5)).toBe('#804400')
  })
})

describe('a pulse fades and switches its layers off', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock('shaders/react')
    vi.resetModules()
  })

  it('lights for about a second and a half, then nothing is left drawing', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    // Stand-ins for the GPU layers: each shows whether it's drawn and how strongly.
    const layer = (name: string) => (p: { visible?: boolean; opacity?: number }) => (
      <i data-layer={name} data-visible={String(p.visible !== false)} data-opacity={p.opacity ?? 1} />
    )
    vi.doMock('shaders/react', () => ({
      Shader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      MeshGradient: layer('mesh'),
      RadialGradient: layer('swell'),
      Ripples: layer('ripples'),
      Godrays: layer('rays'),
      FloatingParticles: layer('sparks'),
    }))
    const { default: SessionShader } = await import('./SessionShader')
    const colours = { bg: '#08090d', accent: '#918eff', accent2: '#c38bff', good: '#4ade80', warn: '#fbbf24' }
    const props = { colours, onReady: () => {}, onUnavailable: () => {} }
    const { container, rerender } = render(<SessionShader pulse={null} {...props} />)
    const swell = () => container.querySelector('[data-layer="swell"]')!
    expect(swell().getAttribute('data-visible')).toBe('false')

    rerender(<SessionShader pulse={{ kind: 'right', strength: 1.5, id: 1 }} {...props} />)
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(swell().getAttribute('data-visible')).toBe('true')
    expect(Number(swell().getAttribute('data-opacity'))).toBeLessThanOrEqual(0.25)

    await act(() => vi.advanceTimersByTimeAsync(1600))
    for (const name of ['swell', 'ripples', 'rays', 'sparks'])
      expect(container.querySelector(`[data-layer="${name}"]`)!.getAttribute('data-visible')).toBe('false')
  })
})
