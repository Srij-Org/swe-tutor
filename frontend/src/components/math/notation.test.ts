import { describe, expect, it } from 'vitest'
import { matricesToLatex } from './notation'
import { symbolsFor, usesMaths } from './symbols'

describe('matricesToLatex', () => {
  it('turns bracket matrices into LaTeX', () => {
    expect(matricesToLatex('Let A = [[1, 2], [3, -4]].')).toBe('Let A = $\\begin{pmatrix} 1 & 2 \\\\ 3 & -4 \\end{pmatrix}$.')
  })
  it('handles several, names and fractions', () => {
    const out = matricesToLatex('A = [[2,1],[0,3]] and B = [[x, 1/2]]')
    expect(out).toContain('\\begin{pmatrix} 2 & 1 \\\\ 0 & 3 \\end{pmatrix}')
    expect(out).toContain('\\begin{pmatrix} x & 1/2 \\end{pmatrix}')
  })
  it('leaves code, existing maths and lists of strings alone', () => {
    const md = "Use `np.array([[1, 2]])`, $[[1, 2]]$, [['a', 'b']] and\n```python\nM = [[1, 2], [3, 4]]\n```"
    expect(matricesToLatex(md)).toBe(md)
  })
  it('leaves ragged lists alone', () => {
    expect(matricesToLatex('[[1, 2], [3]]')).toBe('[[1, 2], [3]]')
  })
})

describe('maths symbols', () => {
  it('knows which topics use maths', () => {
    expect(usesMaths({ id: 'math-matrices', track_id: 'maths' })).toBe(true)
    expect(usesMaths({ id: 'dsa-big-o', track_id: 'dsa' })).toBe(true)
    expect(usesMaths({ id: 'tool-git-basics', track_id: 'tooling' })).toBe(false)
    expect(usesMaths(undefined)).toBe(false)
    expect(symbolsFor({ id: 'tool-git-basics', track_id: 'tooling' }).length).toBeGreaterThan(0)
  })
})
