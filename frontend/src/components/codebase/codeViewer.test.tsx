// The code viewer: a repo file opened from a codebase question or breakdown, in colour, with its
// quoted lines marked, an outline, line numbers to pick, and Esc to close.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { fakeServer } from '../../test/fakeServer'
import { CodeViewer, type CodeRef } from './CodeViewer'

const FILE = {
  path: 'app/store.py',
  commit: '1114d2853cabcdef',
  lang: 'python',
  lines: [
    'class Store:',
    '    """Keeps rows."""',
    '',
    '    def save(self, row):',
    '        return insert(row)',
    '',
    'def main():',
    '    print("<script>alert(1)</script>")',
  ],
  truncated: false,
}

async function open(r: CodeRef = { file: 'app/store.py', start: 4, end: 5 }) {
  fakeServer([[/\/codebases\/demo\/file/, () => FILE]])
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CodeViewer repo="demo" r={r} onClose={onClose} />
    </QueryClientProvider>,
  )
  await screen.findByText('8 lines', { exact: false })
  return { onClose }
}

const line = (n: number) => document.querySelector(`[data-line="${n}"]`)!

describe('CodeViewer', () => {
  it('shows the file in colour', async () => {
    await open()
    expect(line(1).querySelector('.hljs-keyword')?.textContent).toBe('class')
    expect(line(4).querySelector('.hljs-title')?.textContent).toBe('save')
  })

  it('shows code that looks like HTML as text', async () => {
    await open()
    expect(document.querySelector('script')).toBeNull()
    expect(line(8).textContent).toContain('<script>alert(1)</script>')
  })

  it('marks the quoted lines and offers to go back to them', async () => {
    await open()
    expect([1, 4, 5, 6].map((n) => line(n).hasAttribute('data-marked'))).toEqual([false, true, true, false])
    expect(screen.getByRole('button', { name: 'Go to the quoted lines' }).textContent).toContain('Lines 4–5')
    expect(screen.getByRole('button', { name: 'Copy quoted lines' })).toBeTruthy()
  })

  it('picks a line, then a range with shift-click, as a reference to copy', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Line 2' }))
    expect(screen.getByTestId('picked').textContent).toBe('store.py:2')
    fireEvent.click(screen.getByRole('button', { name: 'Line 5' }), { shiftKey: true })
    expect(screen.getByTestId('picked').textContent).toBe('store.py:2-5')
    expect(line(3).hasAttribute('data-picked')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Copy reference' }))
    expect(writeText).toHaveBeenCalledWith('app/store.py:2-5')
    fireEvent.click(screen.getByRole('button', { name: 'Copy these lines' }))
    expect(writeText).toHaveBeenLastCalledWith(FILE.lines.slice(1, 5).join('\n'))
  })

  it("outlines the file's classes and functions, and jumps to one", async () => {
    await open()
    const nav = screen.getByRole('navigation', { name: 'Outline' })
    expect(nav.textContent).toContain('Store')
    expect(nav.textContent).toContain('save')
    expect(nav.textContent).toContain('main')
    fireEvent.click(screen.getByTitle('Line 7'))
    expect(screen.getByTestId('picked').textContent).toBe('store.py:7')
  })

  it('finds a symbol it was pointed at by name', async () => {
    await open({ file: 'app/store.py', symbol: 'main' })
    expect(line(7).hasAttribute('data-marked')).toBe(true)
    expect(screen.getByRole('button', { name: 'Go to the quoted line' }).textContent).toContain('Line 7')
  })

  it('closes on Esc', async () => {
    const { onClose } = await open()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
