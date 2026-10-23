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
})
