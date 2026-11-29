import { BarChart3, BookOpen, Briefcase, Code2, Dumbbell, FileText, FlaskConical, FolderGit2, FolderKanban, Home, Map, Settings, Target, TrendingUp, Trophy } from 'lucide-react'

/** The pages, in the rail's order: the one list of where you can go. The number keys 1-7 jump to
 * them (`Layout`); Settings sits at the rail's foot. ⌘K searches these and the tabs below. */
export const NAV: { to: string; label: string; icon: typeof Home; match: (path: string) => boolean }[] = [
  { to: '/', label: 'Today', icon: Home, match: (p) => p === '/' },
  { to: '/map', label: 'Map', icon: Map, match: (p) => p.startsWith('/map') || p.startsWith('/topic/') },
  { to: '/practice/library', label: 'Practice', icon: Dumbbell, match: (p) => p.startsWith('/practice') || p.startsWith('/codebases/') },
  { to: '/progress', label: 'Progress', icon: TrendingUp, match: (p) => p.startsWith('/progress') },
  { to: '/interviews', label: 'Interviews', icon: Briefcase, match: (p) => p.startsWith('/interviews') },
  { to: '/plan', label: 'Plan', icon: Target, match: (p) => p.startsWith('/plan') },
  { to: '/settings', label: 'Settings', icon: Settings, match: (p) => p.startsWith('/settings') },
]

/** Tabs inside those pages, so ⌘K finds them by name ("leetcode", "stats"). Not a second menu: the
 * rail and each page's tabs are how you click there. */
export const TAB_PAGES: { to: string; label: string; icon: typeof Home; hint: string }[] = [
  { to: '/practice/library', label: 'Library', icon: BookOpen, hint: 'Practice' },
  { to: '/practice/leetcode', label: 'LeetCode', icon: Code2, hint: 'Practice' },
  { to: '/practice/projects', label: 'Projects', icon: FolderKanban, hint: 'Practice' },
  { to: '/practice/codebases', label: 'Codebases', icon: FolderGit2, hint: 'Practice' },
  { to: '/practice/labs', label: 'Labs', icon: FlaskConical, hint: 'Practice' },
  { to: '/progress/memory', label: 'Memory and calibration', icon: BarChart3, hint: 'Progress · stats' },
  { to: '/interviews/practice', label: 'Interview practice', icon: Trophy, hint: 'Interviews · ladder, mock interview, my questions' },
  { to: '/interviews/cv', label: 'CV and scope', icon: FileText, hint: 'Interviews · topics not asked' },
]
