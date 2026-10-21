import { BarChart3, BookOpen, FolderKanban, Home, Map, Settings, TrendingUp } from 'lucide-react'
import type { Tone } from './tones'

/** The pages, each with its own hue (worn by its header and its sidebar entry). */
export const NAV: { to: string; label: string; icon: typeof Home; tone: Tone }[] = [
  { to: '/', label: 'Today', icon: Home, tone: 'indigo' },
  { to: '/map', label: 'Map', icon: Map, tone: 'teal' },
  { to: '/library', label: 'Library', icon: BookOpen, tone: 'amber' },
  { to: '/projects', label: 'Projects', icon: FolderKanban, tone: 'rose' },
  { to: '/progress', label: 'Progress', icon: TrendingUp, tone: 'emerald' },
  { to: '/stats', label: 'Stats', icon: BarChart3, tone: 'sky' },
  { to: '/settings', label: 'Settings', icon: Settings, tone: 'slate' },
]

export const PAGE = Object.fromEntries(NAV.map((n) => [n.label, n])) as Record<string, (typeof NAV)[number]>
