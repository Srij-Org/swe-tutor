import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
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

describe('Markdown code blocks', () => {
  it('label the language they were written in, and copy their code', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    const { container } = render(<Markdown>{'```python\nx = 1 < 2\nprint(x)\n```'}</Markdown>)
    const bar = container.querySelector('.code-block-bar')!
    expect(bar.textContent).toContain('python')
    expect(container.querySelector('pre .hljs-number')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('x = 1 < 2\nprint(x)')
    expect(await screen.findByText('Copied')).toBeTruthy()
  })

  it('leave an unlabelled block unlabelled, even when its colours are guessed', () => {
    const { container } = render(<Markdown>{'```\ndef f():\n    return 1\n```'}</Markdown>)
    expect(container.querySelector('.code-block-bar span')?.textContent).toBe('')
  })

  it('keep inline code as it was', () => {
    const { container } = render(<Markdown>{'Call `save()` here.'}</Markdown>)
    expect(container.querySelector('.code-block')).toBeNull()
  })
})

describe('Markdown code walkthroughs', () => {
  const lesson = '```python\ntotal = sum(xs)\n```\n\n```explain\n- `sum(xs)` adds every number.\n\nWhat it shows: one call.\n```'

  it('sit under their code block, closed, and open on click', () => {
    const { container } = render(<Markdown>{lesson}</Markdown>)
    expect(container.querySelectorAll('pre')).toHaveLength(1)
    expect(container.querySelector('code.language-explain')).toBeNull()
    const details = container.querySelector('.code-block details')!
    expect(details.hasAttribute('open')).toBe(false)
    const summary = screen.getByText('What this code does')
    fireEvent.click(summary)
    expect(details.hasAttribute('open')).toBe(true)
    expect(details.textContent).toContain('What it shows: one call.')
    expect(details.querySelector('li code')?.textContent).toBe('sum(xs)')
  })

  it('leave Copy copying only the code', () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    render(<Markdown>{lesson}</Markdown>)
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('total = sum(xs)')
  })

  it('render a stray one, with no code before it, as text', () => {
    const { container } = render(<Markdown>{'Some words.\n\n```explain\nA **note**.\n```'}</Markdown>)
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('details')).toBeNull()
    expect(container.querySelector('.code-note strong')?.textContent).toBe('note')
  })

  it('stay open when the page around them draws again', () => {
    const page = (marks: { text: string; key: string; active: boolean }[]) => <Markdown marks={marks}>{lesson}</Markdown>
    const { container, rerender } = render(page([]))
    const block = container.querySelector('.code-block')
    fireEvent.click(screen.getByText('What this code does'))
    rerender(page([])) // the tutor opened, a key was typed...
    expect(container.querySelector('.code-block')).toBe(block) // the same block, not a new one like it
    expect(container.querySelector('details')!.hasAttribute('open')).toBe(true)
    rerender(page([{ text: 'one call', key: 'call', active: true }])) // an idea marked in the text
    expect(container.querySelector('.code-block')).toBe(block)
    expect(container.querySelector('details')!.hasAttribute('open')).toBe(true)
  })

  it('keep "What it shows" out of the list above it', () => {
    const tight = '```python\nx = 1\n```\n\n```explain\n- `x = 1` names a value.\nWhat it shows: names.\n```'
    const { container } = render(<Markdown>{tight}</Markdown>)
    expect(container.querySelector('.code-block details li')?.textContent).toBe('x = 1 names a value.')
    expect(container.querySelector('.code-block details p')?.textContent).toBe('What it shows: names.')
  })

  it('leave a diagram without one', () => {
    const { container } = render(<Markdown>{'```mermaid\ngraph TD; A-->B\n```\n```explain\nWords.\n```'}</Markdown>)
    expect(container.querySelector('details')).toBeNull()
    expect(container.querySelector('.code-note')?.textContent).toContain('Words.')
  })
})
