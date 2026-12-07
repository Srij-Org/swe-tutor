// The tab's title follows where you are ("Library – Personal Tutor", "Loops – Personal Tutor"), so the app's
// tabs and history entries can be told apart. The layout names the page from the rail's list (nav.ts); a page about
// one thing (a topic, a codebase, an application, a session) names that instead.
import { useEffect } from 'react'

const APP = 'Personal Tutor'
let base: string | undefined
let name: string | undefined

function apply() {
  const here = name ?? base
  document.title = here && here !== APP ? `${here} – ${APP}` : APP
}

/** The page you're on, from the rail's list (Layout). */
export function useBaseTitle(label: string | undefined) {
  useEffect(() => {
    base = label
    apply()
  }, [label])
}

/** What this page is about, while it's showing (once known). */
export function useTitle(what: string | undefined | null) {
  useEffect(() => {
    if (!what) return
    name = what
    apply()
    return () => {
      if (name === what) name = undefined
      apply()
    }
  }, [what])
}
