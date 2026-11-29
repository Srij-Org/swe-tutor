import type { StatusData } from '../api'

export type Warning = { text: string; tone: 'warn' | 'bad'; to?: string }

/** What needs your attention: raised as island messages once each time the app opens; Settings shows
 * each one beside the setting it's about. */
export function warnings(s: StatusData | undefined): Warning[] {
  if (!s) return []
  const out: Warning[] = []
  if (!(s.claude_ready ?? s.api_key)) out.push({ text: 'No API key. Add one in Settings.', tone: 'warn', to: '/settings' })
  if (s.vault_error) out.push({ text: "Obsidian notes aren't updating. See Settings.", tone: 'warn', to: '/settings' })
  if (s.budget.warn) {
    const spent = `$${s.budget.spent.toFixed(2)} of $${s.budget.budget.toFixed(0)}`
    out.push(
      s.budget.exceeded
        ? { text: `Monthly budget reached: ${spent}`, tone: 'bad', to: '/settings' }
        : { text: `Budget 80% used: ${spent}`, tone: 'warn', to: '/settings' },
    )
  }
  return out
}
