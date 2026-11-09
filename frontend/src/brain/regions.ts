/** Codebases you study (tracks `repo-<slug>`) share one region of the brain, the lobe of the track
 * that reads this app's own code (brain/layout.ts): every lobe already has a curriculum track. Here,
 * apart from the layout, so pages can tell them apart without loading it. */
export const REPO_TRACK_PREFIX = 'repo-'
export const CODEBASE_REGION = 'codebase'
export const isRepoTrack = (id: string) => id.startsWith(REPO_TRACK_PREFIX)
