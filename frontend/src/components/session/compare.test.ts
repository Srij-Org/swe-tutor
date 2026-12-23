// Your code against the model answer: which lines sit level, and which are marked as different.
import { describe, expect, it } from 'vitest'
import { compareLines } from './compare'

/** The two sides as a page shows them, row by row: `*` where a line is marked. */
function sideBySide(yours: string, model: string, language = 'python') {
  const c = compareLines(yours, model, language)
  const at = (side: typeof c.yours, row: number) => {
    const line = side.find((l) => l.row === row)
    return line ? `${line.changed ? '*' : ''}${line.text}` : null
  }
  return Array.from({ length: c.rows }, (_, i) => [at(c.yours, i + 1), at(c.model, i + 1)])
}

describe('your code beside the model answer', () => {
  it('sets the lines they share level, and marks the others', () => {
    const yours = 'def total(xs):\n    out = 0\n    for x in xs:\n        out = x\n    return out'
    const model = 'def total(xs):\n    out = 0\n    for x in xs:\n        out += x\n    return out'
    expect(sideBySide(yours, model)).toEqual([
      ['def total(xs):', 'def total(xs):'],
      ['    out = 0', '    out = 0'],
      ['    for x in xs:', '    for x in xs:'],
      ['*        out = x', '*        out += x'],
      ['    return out', '    return out'],
    ])
  })

  it('puts a line beside the one it nearly is, not just the next one down', () => {
    const yours = 'def last_two(xs):\n    # the last two\n    end = len(xs)\n    return xs[end - 2:end - 1]'
    expect(sideBySide(yours, 'def last_two(xs):\n    return xs[-2:]')).toEqual([
      ['def last_two(xs):', 'def last_two(xs):'],
      ['*    # the last two', null],
      ['*    end = len(xs)', null],
      ['*    return xs[end - 2:end - 1]', '*    return xs[-2:]'],
    ])
  })

  it('shares rows between lines with nothing like them on the other side', () => {
    expect(sideBySide('a = 1\nprint("done")\nz = 9', 'a = 1\nimport os\nos.remove(path)\nz = 9')).toEqual([
      ['a = 1', 'a = 1'],
      ['*print("done")', '*import os'],
      [null, '*os.remove(path)'],
      ['z = 9', 'z = 9'],
    ])
  })

  it('lets blank lines be: they never mark a line or pull one out of place', () => {
    const c = compareLines('\n\na = 1\n\n\nb = 2\n\n', 'a = 1\nb = 2', 'python')
    expect(c.same).toBe(true)
    expect(c.yours[0]).toEqual({ text: 'a = 1', row: 1, changed: false })
    expect(c.yours.some((l) => l.changed)).toBe(false)
  })

  it('says when they are the same, and when they have nothing in common', () => {
    expect(compareLines('a = 1  \r\nb = 2', 'a = 1\nb = 2\n', 'python')).toMatchObject({ same: true, marked: true })
    const apart = compareLines('return sorted(xs)[0]', 'low = xs[0]\nfor x in xs:\n    low = min(low, x)', 'python')
    expect(apart).toMatchObject({ same: false, marked: false })
    expect([...apart.yours, ...apart.model].some((l) => l.changed)).toBe(false) // marking every line would say nothing
  })

  it('marks nothing when they go about it so differently that nearly every line would be', () => {
    const pairs = 'def two_sum(nums, target):\n    for i in range(len(nums)):\n        for j in range(len(nums)):\n            if nums[i] + nums[j] == target:\n                return [i, j]'
    const seen = 'def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i'
    const c = compareLines(pairs, seen, 'python')
    expect(c).toMatchObject({ same: false, marked: false })
    expect([...c.yours, ...c.model].some((l) => l.changed)).toBe(false)
    expect(c.yours[0].row).toBe(c.model[0].row) // (the one they share still sits level)
  })

  it('counts only what changes what the code does', () => {
    const same = (yours: string, model: string, language: string) => compareLines(yours, model, language).same
    expect(same('if ok:\nrun()', 'if ok:\n    run()', 'python')).toBe(false) // indentation is part of Python
    expect(same('if (ok) {\nrun()\n}', 'if (ok) {\n  run();\n}', 'javascript')).toBe(true)
    expect(same("select  name\nfrom users\nwhere city = 'York';", "SELECT name\nFROM users\nWHERE city = 'York'", 'sql')).toBe(true)
    expect(same("select name from users where city = 'york'", "SELECT name FROM users WHERE city = 'York'", 'sql')).toBe(false) // what's in quotes counts
    expect(same('ls -l', 'ls -L', 'bash')).toBe(false)
  })

  it('handles an answer with nothing in it', () => {
    expect(sideBySide('', 'a = 1')).toEqual([['', 'a = 1']])
  })
})
