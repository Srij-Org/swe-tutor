import { BarChart3, BookOpen, Briefcase, FolderGit2, FolderKanban, Home, Map, Settings, TrendingUp } from 'lucide-react'
import type { Tone } from './tones'

/** The pages, in menu order (1-8 jump to them). Their tones now all resolve to the accent (index.css):
 * green, amber and red mean status only (right or at target, in progress, wrong). */
export const NAV: { to: string; label: string; icon: typeof Home; tone: Tone }[] = [
  { to: '/', label: 'Today', icon: Home, tone: 'indigo' },
  { to: '/map', label: 'Map', icon: Map, tone: 'teal' },
  { to: '/library', label: 'Library', icon: BookOpen, tone: 'violet' },
  { to: '/projects', label: 'Projects', icon: FolderKanban, tone: 'fuchsia' },
  { to: '/progress', label: 'Progress', icon: TrendingUp, tone: 'sky' },
  { to: '/stats', label: 'Stats', icon: BarChart3, tone: 'slate' },
  { to: '/settings', label: 'Settings', icon: Settings, tone: 'slate' },
  // Last, so the keys you know keep their pages.
  { to: '/interviews', label: 'Interviews', icon: Briefcase, tone: 'amber' },
  { to: '/codebases', label: 'Codebases', icon: FolderGit2, tone: 'teal' },
]

export const PAGE = Object.fromEntries(NAV.map((n) => [n.label, n])) as Record<string, (typeof NAV)[number]>
