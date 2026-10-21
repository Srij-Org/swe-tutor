export type Tone = 'indigo' | 'violet' | 'sky' | 'teal' | 'emerald' | 'amber' | 'rose' | 'fuchsia' | 'slate'

const TRACK_TONES: Tone[] = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet', 'emerald', 'fuchsia']

/** A steady hue per track (keyed on its display name, which every API row carries). */
export function trackTone(trackName: string): Tone {
  let h = 0
  for (const ch of trackName) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TRACK_TONES[h % TRACK_TONES.length]
}
