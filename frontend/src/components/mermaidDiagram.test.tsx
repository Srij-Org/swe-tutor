// A diagram that's being typed: a half-typed line can't be drawn, the next text can.
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MermaidDiagram } from './MermaidDiagram'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (_id: string, code: string) => {
      if (!code.endsWith(';')) throw new Error('Parse error')
      return { svg: `<svg aria-label="${code}"></svg>` }
    }),
  },
}))

const drawn = () => document.querySelector('svg')?.getAttribute('aria-label') ?? null

describe('a Mermaid diagram', () => {
  it('is drawn once its text can be, after text that could not', async () => {
    const { rerender } = render(<MermaidDiagram code="A--" />)
    await waitFor(() => expect(screen.getByText('A--').parentElement!.className).toBe('')) // tried, and shown as text
    expect(drawn()).toBeNull()
    rerender(<MermaidDiagram code="A-->B;" />)
    await waitFor(() => expect(drawn()).toBe('A-->B;'))
  })

  it("shows its source when it can't be drawn, not the diagram before it", async () => {
    const { rerender } = render(<MermaidDiagram code="A-->B;" />)
    await waitFor(() => expect(drawn()).toBe('A-->B;'))
    rerender(<MermaidDiagram code="C--" />)
    expect(await screen.findByText('C--')).toBeTruthy()
    expect(drawn()).toBeNull()
  })

  it('while you type one, stays as it last worked and says so', async () => {
    const { rerender } = render(<MermaidDiagram code="A-->B;" typing />)
    await waitFor(() => expect(drawn()).toBe('A-->B;'))
    rerender(<MermaidDiagram code="A-->B; B--" typing />)
    expect(await screen.findByText(/last version that worked/)).toBeTruthy()
    expect(drawn()).toBe('A-->B;')
    rerender(<MermaidDiagram code="A-->B; B-->C;" typing />)
    await waitFor(() => expect(drawn()).toBe('A-->B; B-->C;'))
    expect(screen.queryByText(/last version that worked/)).toBeNull()
  })
})
