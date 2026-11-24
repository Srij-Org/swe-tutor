import { BarChart3, BookOpen, Briefcase, FolderGit2, FolderKanban, Home, Map, Settings, TrendingUp } from 'lucide-react'

/** The pages, in menu order (1-9 jump to them). Library, Projects and Codebases live in Practice, Stats
 * in Progress: the same keys reach them in their new homes. */
export const NAV: { to: string; label: string; icon: typeof Home }[] = [
  { to: '/', label: 'Today', icon: Home },
  { to: '/map', label: 'Map', icon: Map },
  { to: '/practice/library', label: 'Library', icon: BookOpen },
  { to: '/practice/projects', label: 'Projects', icon: FolderKanban },
  { to: '/progress', label: 'Progress', icon: TrendingUp },
  { to: '/progress/memory', label: 'Stats', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
  // Last, so the keys you know keep their pages.
  { to: '/interviews', label: 'Interviews', icon: Briefcase },
  { to: '/practice/codebases', label: 'Codebases', icon: FolderGit2 },
]

export const PAGE = Object.fromEntries(NAV.map((n) => [n.label, n])) as Record<string, (typeof NAV)[number]>
