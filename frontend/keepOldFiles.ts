import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const DAYS = 14
const BUILDS = 10 // most of the app's files get a new name each time: about 8 MB a build

/** A build leaves the files of the ones before it where they are, so a window that was open can still load the parts
 * it hasn't needed yet (the code editor, the brain). They go two weeks after they were replaced, or ten builds on. */
export function keepOldFiles(): Plugin {
  return {
    name: 'keep-old-files',
    apply: 'build',
    config: () => ({ build: { emptyOutDir: false } }),
    writeBundle: ({ dir }, bundle) => tidy(dir!, Object.keys(bundle), Date.now()),
  }
}

/** Deletes what builds before this one (made of the files `built`) left in `dir` long enough ago. When each file was
 * replaced is written down there: its own date is when it was made, which may be weeks before. */
export function tidy(dir: string, built: string[], now: number) {
  const list = join(dir, 'replaced.json')
  let known: Record<string, number> = {}
  try {
    known = JSON.parse(readFileSync(list, 'utf8'))
  } catch {} // none yet, or a build was cut short: they count from now
  const current = new Set(built)
  const old = readdirSync(join(dir, 'assets')).map((name) => `assets/${name}`).filter((file) => !current.has(file))
  const replaced = new Map(old.map((file) => [file, known[file] ?? now]))
  const recent = new Set([...new Set(replaced.values())].sort((a, b) => b - a).slice(0, BUILDS))
  for (const [file, at] of replaced) {
    if (now - at < DAYS * 86_400_000 && recent.has(at)) continue
    rmSync(join(dir, file))
    replaced.delete(file)
  }
  writeFileSync(list, JSON.stringify(Object.fromEntries(replaced)))
}
