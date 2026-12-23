// A build leaves the files it replaces for a while: a window that's been open since before it can still load the
// parts it hasn't needed yet.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { tidy } from './keepOldFiles.ts'

const DAY = 86_400_000
const START = Date.UTC(2026, 0, 1)
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-dist-'))
  mkdirSync(join(dir, 'assets'))
})
afterEach(() => rmSync(dir, { recursive: true }))

/** Writes a build made of `names`, as Vite does, then tidies up after it. */
function build(day: number, ...names: string[]) {
  const files = names.map((n) => `assets/${n}`)
  for (const f of files) {
    writeFileSync(join(dir, f), '')
    utimesSync(join(dir, f), new Date(START + day * DAY), new Date(START + day * DAY))
  }
  tidy(dir, ['index.html', ...files], START + day * DAY)
}
const kept = () => readdirSync(join(dir, 'assets')).sort()

it('keeps what a build replaced for two weeks from then, however long it had been in use', () => {
  build(0, 'index-a.js', 'react.js')
  build(30, 'index-b.js', 'react.js')
  expect(kept()).toEqual(['index-a.js', 'index-b.js', 'react.js'])
  build(43, 'index-b.js', 'react.js')
  expect(kept()).toEqual(['index-a.js', 'index-b.js', 'react.js'])
  build(44, 'index-b.js', 'react.js')
  expect(kept()).toEqual(['index-b.js', 'react.js'])
})

it('counts afresh for a file that came back into use', () => {
  build(0, 'index-a.js')
  build(1, 'index-b.js')
  build(10, 'index-a.js') // put back as it was
  build(20, 'index-c.js')
  build(24, 'index-c.js')
  expect(kept()).toEqual(['index-a.js', 'index-c.js'])
})

it('keeps the last ten builds at most: a day of rebuilding is not left on the disk', () => {
  for (let i = 0; i < 15; i++) build(i / 100, `index-${String(i).padStart(2, '0')}.js`)
  expect(kept()).toEqual(['04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14'].map((n) => `index-${n}.js`))
})

it('goes on after a build that was cut short', () => {
  build(0, 'index-a.js')
  writeFileSync(join(dir, 'replaced.json'), '{"assets/ind')
  build(1, 'index-b.js')
  expect(existsSync(join(dir, 'assets/index-a.js'))).toBe(true)
})
