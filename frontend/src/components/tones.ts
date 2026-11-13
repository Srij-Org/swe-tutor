/** A colour for a block and everything in it (`tone-…` in index.css): the accent, a quiet grey, or a
 * status. There are no per-page hues: green, amber and red mean status only (right or at target, in
 * progress or a warning, wrong or at risk). */
export type Tone = 'accent' | 'muted' | 'good' | 'warn' | 'bad'
