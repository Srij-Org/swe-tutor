import type { StatusData } from '../api'
import { day, gb } from './egress'

export type Warning = { text: string; tone: 'warn' | 'bad'; to: string }

/** What needs your attention: raised as island messages once each time the app opens; Settings marks the section each is
 * about (`to`), which shows it beside the setting. */
export function warnings(s: StatusData | undefined): Warning[] {
  if (!s) return []
  const out: Warning[] = []
  if (!(s.claude_ready ?? s.api_key)) out.push({ text: 'No API key. Add one in Settings.', tone: 'warn', to: '/settings/claude' })
  if (s.vault_error) out.push({ text: "Obsidian notes aren't updating. See Settings.", tone: 'warn', to: '/settings/obsidian' })
  if (s.budget.warn) {
    const spent = `$${s.budget.spent.toFixed(2)} of $${s.budget.budget.toFixed(0)}`
    out.push(
      s.budget.exceeded
        ? { text: `Monthly budget reached: ${spent}`, tone: 'bad', to: '/settings/spending' }
        : { text: `Budget 80% used: ${spent}`, tone: 'warn', to: '/settings/spending' },
    )
  }
  if (s.egress?.saver) {
    const used = `${gb(s.egress.used_bytes)} of ${gb(s.egress.quota_bytes)}`
    out.push(
      s.egress.exceeded
        ? { text: `Shared database allowance used up: ${used}. Resets ${day(s.egress.resets_on)}.`, tone: 'bad', to: '/settings/about' }
        : s.egress.urgent
          ? { text: `Shared database nearly at its limit: ${used}. Quit the app between sessions.`, tone: 'bad', to: '/settings/about' }
          : { text: `Shared database saver mode: ${used} used`, tone: 'warn', to: '/settings/about' },
    )
  }
  return out
}
