import { describe, expect, it } from 'vitest'
import { highlightLines, outline, splitLines } from './highlight'

const PY = [
  'class Store(Base):',
  '    """Keeps rows.',
  '    Across lines."""',
  '',
  '    def save(self, row):',
  '        return insert(row)',
  '',
  'def main():',
  '    pass',
]

describe('highlightLines', () => {
  it('gives one line of HTML per line of code', () => {
    expect(highlightLines(PY, 'python')).toHaveLength(PY.length)
  })

  it('keeps a docstring coloured on every line it spans', () => {
    const html = highlightLines(PY, 'python')
    expect(html[1]).toContain('<span class="hljs-string">')
    expect(html[2]).toMatch(/^<span class="hljs-string">\s+Across lines\.(&quot;){3}<\/span>$/)
  })

  it('escapes the code', () => {
    const html = highlightLines(['if a < b && c > d: pass'], 'python')
    expect(html[0]).toContain('&lt;')
    expect(html[0]).toContain('&amp;&amp;')
    expect(html[0]).not.toMatch(/ < /)
  })

  it('leaves a language it does not know as escaped text', () => {
    expect(highlightLines(['val x = a < b'], 'scala-ish')).toEqual(['val x = a &lt; b'])
    expect(highlightLines(['plain'], '')).toEqual(['plain'])
  })

  it("reads the repo's short language names", () => {
    expect(highlightLines(['const n: number = 1'], 'ts')[0]).toContain('hljs-keyword')
    expect(highlightLines(['let x = <A />'], 'tsx')[0]).toContain('hljs-')
  })
})

describe('splitLines', () => {
  it('closes spans at a line end and reopens them on the next line', () => {
    expect(splitLines('<span class="a">x\n<span class="b">y\nz</span></span>w')).toEqual([
      '<span class="a">x</span>',
      '<span class="a"><span class="b">y</span></span>',
      '<span class="a"><span class="b">z</span></span>w',
    ])
  })
})

describe('outline', () => {
  it("lists a Python file's classes and functions, methods nested", () => {
    expect(outline(highlightLines(PY, 'python'), PY)).toEqual([
      { name: 'Store', kind: 'class', line: 1, depth: 0 },
      { name: 'save', kind: 'function', line: 5, depth: 1 },
      { name: 'main', kind: 'function', line: 8, depth: 0 },
    ])
  })

  it('finds definitions in TypeScript, not calls, base classes or types', () => {
    const ts = [
      'class Box extends Base {',
      '  open() { run(); x.go(1) }',
      '}',
      'export async function load(): Promise<void> {}',
      'export const make = (a: number) => a',
    ]
    expect(outline(highlightLines(ts, 'ts'), ts).map((s) => `${s.kind}:${s.name}:${s.depth}`)).toEqual([
      'class:Box:0',
      'function:open:1',
      'function:load:0',
      'function:make:0',
    ])
  })

  it('finds a Go function', () => {
    const go = ['func Main() {}']
    expect(outline(highlightLines(go, 'go'), go)).toEqual([{ name: 'Main', kind: 'function', line: 1, depth: 0 }])
  })
})
