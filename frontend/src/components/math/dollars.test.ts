import { describe, expect, it } from 'vitest'
import { escapeLooseDollars } from './dollars'

describe('escapeLooseDollars', () => {
  it('escapes prices that would otherwise pair up as maths', () => {
    expect(escapeLooseDollars('over $50, and with $80 orders')).toBe('over \\$50, and with \\$80 orders')
  })
  it('keeps inline maths, including maths that starts with a digit', () => {
    for (const s of ['$x^2$', 'about $4h$.', '$2^2 = 4$ and $2^3 = 8$']) expect(escapeLooseDollars(s)).toBe(s)
  })
  it('escapes a price before maths without breaking the maths', () => {
    expect(escapeLooseDollars('costs $5 to compute $x$')).toBe('costs \\$5 to compute $x$')
  })
  it('does not close maths on a $ followed by a digit (a range of prices)', () => {
    expect(escapeLooseDollars('$300-$600 a day')).toBe('\\$300-\\$600 a day')
  })
  it('leaves code, display maths and escaped dollars alone', () => {
    const s = 'Run `echo $HOME $PATH`, see $$a + b$$, pay \\$5.\n```sh\nx=$1 $2\n```'
    expect(escapeLooseDollars(s)).toBe(s)
  })
})
