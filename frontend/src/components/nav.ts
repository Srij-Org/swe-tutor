import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { BarChart3, BookOpen, Lightbulb, Briefcase, Code2, Dumbbell, FileText, FlaskConical, FolderGit2, FolderKanban, Home, Map, Settings, Target, TrendingUp, Trophy } from 'lucide-react'
import { api, type StatusData } from '../api'

/** What only some subjects have (a subject's `features:`); a page or tab needing one shows only while
 * an active subject has it. */
export type Feature = 'interviews' | 'codebases' | 'projects' | 'leetcode' | 'labs'

/** The pages, in the rail's order: the one list of where you can go. The number keys 1-7 jump to
 * them (`Layout`); Settings sits at the rail's foot. ⌘K searches these and the tabs below. */
export const NAV: { to: string; label: string; icon: typeof Home; match: (path: string) => boolean; feature?: Feature }[] = [
  { to: '/', label: 'Today', icon: Home, match: (p) => p === '/' },
  { to: '/map', label: 'Map', icon: Map, match: (p) => p.startsWith('/map') || p.startsWith('/topic/') },
  { to: '/practice/library', label: 'Practice', icon: Dumbbell, match: (p) => p.startsWith('/practice') || p.startsWith('/codebases/') },
  { to: '/progress', label: 'Progress', icon: TrendingUp, match: (p) => p.startsWith('/progress') },
  { to: '/interviews', label: 'Interviews', icon: Briefcase, match: (p) => p.startsWith('/interviews'), feature: 'interviews' },
  { to: '/plan', label: 'Plan', icon: Target, match: (p) => p.startsWith('/plan') },
  { to: '/settings', label: 'Settings', icon: Settings, match: (p) => p.startsWith('/settings') },
]

/** Tabs inside those pages, so ⌘K finds them by name ("leetcode", "stats"). Not a second menu: the
 * rail and each page's tabs are how you click there. */
export const TAB_PAGES: { to: string; label: string; icon: typeof Home; hint: string; feature?: Feature }[] = [
  { to: '/practice/library', label: 'Library', icon: BookOpen, hint: 'Practice' },
  { to: '/practice/leetcode', label: 'LeetCode', icon: Code2, hint: 'Practice', feature: 'leetcode' },
  { to: '/practice/projects', label: 'Projects', icon: FolderKanban, hint: 'Practice', feature: 'projects' },
  { to: '/practice/codebases', label: 'Codebases', icon: FolderGit2, hint: 'Practice', feature: 'codebases' },
  { to: '/practice/labs', label: 'Labs', icon: FlaskConical, hint: 'Practice', feature: 'labs' },
  { to: '/progress/memory', label: 'Memory and calibration', icon: BarChart3, hint: 'Progress · stats' },
  { to: '/interviews/practice', label: 'Interview practice', icon: Trophy, hint: 'Interviews · ladder, mock interview, my questions', feature: 'interviews' },
  { to: '/guide', label: 'How to use it well', icon: Lightbulb, hint: 'Guide · how each part works, and why' },
  { to: '/interviews/cv', label: 'CV and scope', icon: FileText, hint: 'Interviews · topics not asked', feature: 'interviews' },
]

/** Whether a page or tab needing `feature` shows: yes until /status says which features your active
 * subjects have, so nothing disappears while it loads (or on an older server that doesn't say). */
export function useFeatures(): (entry: { feature?: Feature }) => boolean {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const on = status.data?.features
  const key = on?.join() ?? null
  return useCallback((entry) => !entry.feature || !on || on.includes(entry.feature), [key])
}

/** The rail's pages you have, in its order (the number keys follow it). */
export function useNav() {
  const shows = useFeatures()
  return useMemo(() => NAV.filter(shows), [shows])
}
