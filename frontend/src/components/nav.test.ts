// The one list of where everything is: what the header's trail, the tab's title and the rail's light go by.
import { describe, expect, it } from 'vitest'
import main from '../main.tsx?raw'
import { placeAt } from './nav'

/** The addresses main.tsx gives one of the apps, their parts filled in; not the old ones that only send you on. */
function addresses(app: 'MAC_ROUTES' | 'PHONE_ROUTES'): string[] {
  const pages = main.split(`const ${app} = (`)[1].split('\n)\n')[0].split('Layout />}>')[1]
  const paths = pages.split('\n').filter((line) => !line.includes('<Moved')).flatMap((line) => /path="([^"*]+)"/.exec(line)?.[1] ?? [])
  const part = (p: string) => (p.startsWith('/practice') ? 'library' : p.startsWith('/progress') ? 'memory' : p.startsWith('/plan') ? 'goals' : 'claude')
  return ['/', ...paths.map((p) => p.replace(/:(tab|section)/, part(p)).replace(':id', '3').replace(':slug', 'x'))]
}
const labels = (path: string, phone = false) => placeAt(path, phone).trail.map((step) => step.label).join(' / ')

describe('where everything is', () => {
  it('has a place for every page the app has, on the computer and on the phone', () => {
    expect(addresses('MAC_ROUTES')).toContain('/codebases/x')
    expect(addresses('MAC_ROUTES').filter((path) => !labels(path))).toEqual([])
    expect(addresses('PHONE_ROUTES')).toContain('/stats')
    expect(addresses('PHONE_ROUTES').filter((path) => !labels(path, true))).toEqual([])
  })

  it.each([
    ['/', 'Today'],
    ['/study', 'Today / Study something specific'],
    ['/map', 'Map'],
    ['/topic/db-indexes', 'Map'],
    ['/practice/library', 'Practice / Library'],
    ['/practice/labs/', 'Practice / Labs'],
    ['/codebases/tinyshop', 'Practice / Codebases'],
    ['/progress', 'Progress'],
    ['/progress/memory', 'Progress / Memory and calibration'],
    ['/interviews/cv', 'Interviews / CV and scope'],
    ['/interviews/12', 'Interviews'],
    ['/settings/spending', 'Settings / Spending'],
    ['/plan/depth', 'Plan / Depth and open topics'],
    ['/subjects/new', 'Settings / Subjects / Add a subject'],
    ['/subjects/drafts/astronomy', 'Settings / Subjects'],
    ['/guide', 'Guide'],
    ['/mapping', ''],
  ])('puts %s under %s', (path, where) => expect(labels(path)).toBe(where))

  it('puts a page on the phone under one of its tabs, or nowhere when it is only on your computer', () => {
    expect(labels('/topic/db-indexes', true)).toBe('Topics')
    expect(labels('/stats', true)).toBe('More / Stats')
    expect(labels('/settings/claude', true)).toBe('')
  })
})
