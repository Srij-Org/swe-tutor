// Which keys this computer's keyboard shows, for shortcut labels: ⌘ and ⌥ on a Mac, Ctrl and Alt on
// Windows and Linux. Read each time (not once at load) so a test can switch platforms. The key
// handlers already accept either modifier; these only name them.

export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

/** The modifier for shortcuts like Ctrl+K and Ctrl+Enter: ⌘ on a Mac. */
export function modKey(): string {
  return isMac() ? '⌘' : 'Ctrl'
}

/** An Alt shortcut as this keyboard writes it: ⌥M on a Mac, Alt+M elsewhere. */
export function altChord(key: string): string {
  return isMac() ? `⌥${key}` : `Alt+${key}`
}
