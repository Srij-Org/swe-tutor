import { BarChart3, BookOpen, FolderKanban, Home, Map, Settings, TrendingUp } from 'lucide-react'
import type { Tone } from './tones'

/** The pages, each with its own hue (worn by its header, sections and sidebar entry). Never green,
 * amber or red: those mean status (right or at target, in progress, wrong). */
export const NAV: { to: string; label: string; icon: typeof Home; tone: Tone }[] = [
  { to: '/', label: 'Today', icon: Home, tone: 'indigo' },
  { to: '/map', label: 'Map', icon: Map, tone: 'teal' },
  { to: '/library', label: 'Library', icon: BookOpen, tone: 'violet' },
  { to: '/projects', label: 'Projects', icon: FolderKanban, tone: 'fuchsia' },
  { to: '/progress', label: 'Progress', icon: TrendingUp, tone: 'sky' },
  { to: '/stats', label: 'Stats', icon: BarChart3, tone: 'slate' },
  { to: '/settings', label: 'Settings', icon: Settings, tone: 'slate' },
]

export const PAGE = Object.fromEntries(NAV.map((n) => [n.label, n])) as Record<string, (typeof NAV)[number]>
