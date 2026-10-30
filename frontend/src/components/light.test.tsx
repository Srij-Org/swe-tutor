// Inside a session the light is still: a low glow, and one flare of the window's edge when an answer
// is marked (warm when right, ash when not), none with motion off. The phone's light is still too.
// And odometer numbers.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setCalm } from '../calm'
import { Ambience } from './Ambience'
import { signalAnswer, SessionLight, type LightKind } from './SessionLight'
import { Odometer } from './ui'

function heard() {
  const kinds: LightKind[] = []
  const on = (e: Event) => kinds.push((e as CustomEvent<{ kind: LightKind }>).detail.kind)
  window.addEventListener('tutor:light', on)
  return { kinds, stop: () => window.removeEventListener('tutor:light', on) }
}

describe('the session light answers to verdicts', () => {
  afterEach(() => setCalm(false))

  it('flares warm for a right answer and cools for a miss', () => {
    const { kinds, stop } = heard()
    signalAnswer(1, 2)
    signalAnswer(0.3, 3)
    stop()
    expect(kinds).toEqual(['right', 'wrong'])
  })

  it("stays still for \"I don't know\" and questions held back until after the lesson", () => {
    const { kinds, stop } = heard()
    signalAnswer(0, null)
    signalAnswer(null, 3)
    stop()
    expect(kinds).toEqual([])
  })

  it('is a still glow, with one flare at the edge for an answer', async () => {
    const { container } = render(<SessionLight />)
    expect(container.querySelector('.session-glow')).not.toBeNull()
    expect(container.querySelector('.session-flare')).toBeNull()
    signalAnswer(1, 4)
    await waitFor(() => expect(container.querySelector('.session-flare-right')).not.toBeNull())
  })

  it('does not flare with Fewer animations on', async () => {
    setCalm(true)
    const { container } = render(<SessionLight />)
    signalAnswer(0.2, 3)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelector('.session-flare')).toBeNull()
  })
})

describe("the phone's light", () => {
  it('is a still gradient, with nothing drawn on a canvas', () => {
    const { container } = render(<Ambience tone="sky" />)
    expect(container.querySelector('.ambience-still')).not.toBeNull()
    expect(container.querySelector('canvas')).toBeNull()
  })
})

describe('Odometer', () => {
  it('keeps the text as given, and rolls each digit to its place', async () => {
    const { container } = render(
      <p>
        <Odometer text="12.5 h this week" />
      </p>,
    )
    expect(container.textContent).toBe('12.5 h this week')
    const reels = [...container.querySelectorAll<HTMLElement>('.odo-digit')]
    expect(reels).toHaveLength(3)
    await waitFor(() => expect(reels.map((r) => r.style.getPropertyValue('--n'))).toEqual(['1', '2', '5']))
  })

  it('leaves text without a number alone', () => {
    render(
      <p>
        <Odometer text="none yet" />
      </p>,
    )
    expect(screen.getByText('none yet')).toBeTruthy()
  })
})
