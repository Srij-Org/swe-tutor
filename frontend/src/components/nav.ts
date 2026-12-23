import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { BarChart3, BookOpen, Lightbulb, Briefcase, Code2, Dumbbell, FileText, FlaskConical, FolderGit2, FolderKanban, Home, ListTree, Map, MoreHorizontal, Settings, Target, TrendingUp, Trophy } from 'lucide-react'
import { api, type StatusData } from '../api'
import { CLOUD } from '../mode'

/** What only some subjects have (a subject's `features:`); a page or tab needing one shows only while
 * an active subject has it. */
export type Feature = 'interviews' | 'codebases' | 'projects' | 'leetcode' | 'labs'

/** A page, as a step of the trail to it: its address and what it's called there. */
export type Crumb = { to: string; label: string; icon?: typeof Home }
type Page = Required<Crumb> & { feature?: Feature }

const TODAY: Page = { to: '/', label: 'Today', icon: Home }
const MAP: Page = { to: '/map', label: 'Map', icon: Map }
const PRACTICE: Page = { to: '/practice/library', label: 'Practice', icon: Dumbbell }
const PROGRESS: Page = { to: '/progress', label: 'Progress', icon: TrendingUp }
const INTERVIEWS: Page = { to: '/interviews', label: 'Interviews', icon: Briefcase, feature: 'interviews' }
const PLAN: Page = { to: '/plan', label: 'Plan', icon: Target }
const SETTINGS: Page = { to: '/settings', label: 'Settings', icon: Settings }

/** The pages, in the rail's order. The number keys 1-7 jump to them (`Layout`); Settings sits at the rail's foot. ⌘K
 * searches these and the tabs below. */
export const NAV: Page[] = [TODAY, MAP, PRACTICE, PROGRESS, INTERVIEWS, PLAN, SETTINGS]

/** Tabs inside those pages (the one they're `under`), so ⌘K finds them by name ("leetcode", "stats"). Not a second
 * menu: the rail and each page's tabs are how you click there. */
export const TAB_PAGES: (Page & { under?: Page; hint?: string })[] = [
  { to: '/practice/library', label: 'Library', icon: BookOpen, under: PRACTICE },
  { to: '/practice/leetcode', label: 'LeetCode', icon: Code2, under: PRACTICE, feature: 'leetcode' },
  { to: '/practice/projects', label: 'Projects', icon: FolderKanban, under: PRACTICE, feature: 'projects' },
  { to: '/practice/codebases', label: 'Codebases', icon: FolderGit2, under: PRACTICE, feature: 'codebases' },
  { to: '/practice/labs', label: 'Labs', icon: FlaskConical, under: PRACTICE, feature: 'labs' },
  { to: '/progress/memory', label: 'Memory and calibration', icon: BarChart3, under: PROGRESS, hint: 'stats' },
  { to: '/interviews/practice', label: 'Interview practice', icon: Trophy, under: INTERVIEWS, hint: 'ladder, mock interview, my questions', feature: 'interviews' },
  { to: '/guide', label: 'How to use it well', icon: Lightbulb, hint: 'Guide · how each part works, and why' },
  { to: '/interviews/cv', label: 'CV and scope', icon: FileText, under: INTERVIEWS, hint: 'topics not asked', feature: 'interviews' },
]

/** The phone's tabs: four, so each is a wide target (at least 44pt) on a 393pt-wide screen. */
const TOPICS: Page = { to: '/topics', label: 'Topics', icon: ListTree }
const MORE: Page = { to: '/more', label: 'More', icon: MoreHorizontal }
export const PHONE_NAV: Page[] = [TODAY, PROGRESS, TOPICS, MORE]

type Place = {
  /** Its address, or the pattern of a kind of page's. */
  at: string | RegExp
  /** The pages it's under, then its own name (what its heading says). */
  trail: Crumb[]
  /** It's about one thing (a topic, an application), whose name it adds itself once it knows it (`useTitle`, title.ts). */
  about?: boolean
  /** Always a press away, or somewhere you only pass through: never one of ⌘K's recent places. */
  passing?: boolean
}

/** Where everything is: the one list the header's trail, the tab's title, the rail's light and ⌘K's recent places go by.
 * A new page needs a line here (nav.test.ts checks every address the app has). */
const PLACES: Place[] = [
  { at: '/', trail: [TODAY], passing: true },
  { at: '/study', trail: [TODAY, { to: '/study', label: 'Study something specific' }], passing: true },
  { at: '/guide', trail: [{ to: '/guide', label: 'Guide', icon: Lightbulb }] },
  { at: '/welcome', trail: [{ to: '/welcome', label: 'Welcome' }], passing: true },
  { at: '/subjects/new', trail: [SETTINGS, { to: '/subjects/new', label: 'Add a subject' }], passing: true },
  { at: /^\/subjects\/drafts\//, trail: [SETTINGS], about: true, passing: true },
  { at: /^\/topic\//, trail: [MAP], about: true },
  { at: /^\/codebases\//, trail: [PRACTICE, TAB_PAGES.find((t) => t.to === '/practice/codebases')!], about: true },
  { at: /^\/interviews\/\d+$/, trail: [INTERVIEWS], about: true },
  ...TAB_PAGES.map((t) => ({ at: t.to, trail: t.under ? [t.under, t] : [t] })),
  ...NAV.map((n) => ({ at: n.to, trail: [n] })),
]
const PHONE_PLACES: Place[] = [
  { at: /^\/topic\//, trail: [TOPICS], about: true },
  { at: '/stats', trail: [MORE, { to: '/stats', label: 'Stats' }] },
  ...PHONE_NAV.map((n) => ({ at: n.to, trail: [n] })),
]
/** An address on neither list: an old one on its way to its page's new home, or one that was never there. */
const NOWHERE: Place = { at: '', trail: [], passing: true }

/** Where an address is. */
export function placeAt(path: string, phone = CLOUD): Place {
  const at = path.replace(/(.)\/+$/, '$1')
  return (phone ? PHONE_PLACES : PLACES).find((p) => (typeof p.at === 'string' ? p.at === at : p.at.test(at))) ?? NOWHERE
}

/** Whether a page or tab needing `feature` shows: once /status says the subject you're in has it, so
 * another subject's pages never flash up while it loads. */
export function useFeatures(): (entry: { feature?: Feature }) => boolean {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const on = status.data?.features
  const key = on?.join() ?? null
  return useCallback((entry) => !entry.feature || !!on?.includes(entry.feature), [key])
}

/** The rail's pages you have, in its order (the number keys follow it). */
export function useNav() {
  const shows = useFeatures()
  return useMemo(() => NAV.filter(shows), [shows])
}
