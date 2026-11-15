import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'
import { MathsNotation } from './math/notation'

describe('Markdown', () => {
  it('shows a bracket matrix as maths inside maths topics', () => {
    const { container } = render(
      <MathsNotation.Provider value={true}>
        <Markdown>{'Let A = [[1, 2], [3, 4]].'}</Markdown>
      </MathsNotation.Provider>,
    )
    expect(container.querySelector('.katex')).not.toBeNull()
    expect(container.textContent).not.toContain('[[1, 2]')
  })
  it('leaves it as written elsewhere, where a list of lists is code', () => {
    const { container } = render(<Markdown>{'grid = [[1, 2], [3, 4]]'}</Markdown>)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('[[1, 2], [3, 4]]')
  })
  it('renders LaTeX written as LaTeX', () => {
    const { container } = render(<Markdown>{'$x^2$'}</Markdown>)
    expect(container.querySelector('.katex')).not.toBeNull()
  })
  it('keeps two prices in a sentence as text, not maths', () => {
    const text = "Never recommend refunds over $50. The model refuses customers with $80 damaged-item orders."
    const { container } = render(<Markdown>{text}</Markdown>)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toBe(text)
  })
  it('still renders maths beside prices', () => {
    const { container } = render(<Markdown>{'It costs $5 to compute $2^{10}$, about $4h$ in total.'}</Markdown>)
    expect(container.querySelectorAll('.katex')).toHaveLength(2)
    expect(container.textContent).toContain('It costs $5 to compute')
  })
})
