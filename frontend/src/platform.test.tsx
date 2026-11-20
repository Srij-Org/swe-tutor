// Shortcut labels name this computer's keys: ⌘ and ⌥ on a Mac, Ctrl and Alt on Windows and Linux.
// The keys themselves already work with either (handlers check metaKey || ctrlKey, and altKey).
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MathTextarea } from './components/math/MathTextarea'
import { ShortcutsOverlay } from './components/session/ShortcutsOverlay'
import { altChord, isMac, modKey } from './platform'

function onPlatform(platform: string) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
}

afterEach(() => vi.restoreAllMocks())

describe('platform keys', () => {
  it('names a Mac keyboard’s keys', () => {
    onPlatform('MacIntel')
    expect([isMac(), modKey(), altChord('M')]).toEqual([true, '⌘', '⌥M'])
  })

  it('names a Windows keyboard’s keys', () => {
    onPlatform('Win32')
    expect([isMac(), modKey(), altChord('M')]).toEqual([false, 'Ctrl', 'Alt+M'])
  })

  it('shows Ctrl + Enter in the shortcuts list on Windows', () => {
    onPlatform('Win32')
    render(<ShortcutsOverlay onClose={() => {}} />)
    expect(screen.queryByText('⌘')).toBeNull()
    expect(screen.getAllByText('Ctrl').length).toBe(2) // the list and the note under it
  })

  it('shows ⌘ + Enter on a Mac', () => {
    onPlatform('MacIntel')
    render(<ShortcutsOverlay onClose={() => {}} />)
    expect(screen.getAllByText('⌘').length).toBe(2)
  })

  it('labels the maths symbol search Alt+M on Windows', () => {
    onPlatform('Win32')
    render(<MathTextarea value="" onChange={() => {}} />)
    expect(screen.getByText('Alt+M')).toBeTruthy()
    expect(screen.queryByText('⌥M')).toBeNull()
  })
})
