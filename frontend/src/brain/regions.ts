/** Codebases you study (tracks `repo-<slug>`) share one region of the brain, the lobe of the track
 * that reads this app's own code (brain/layout.ts): every lobe already has a curriculum track. Here,
 * apart from the layout, so pages can tell them apart without loading it. */
export const REPO_TRACK_PREFIX = 'repo-'
export const CODEBASE_REGION = 'codebase'
export const isRepoTrack = (id: string) => id.startsWith(REPO_TRACK_PREFIX)
/** Tracks taught only inside interview drills (curriculum/tracks/18-interviewing.yaml) share the lobe
 * of the track they build on, as codebases share one: every lobe already has a curriculum track. */
export const DRILL_TRACKS: Record<string, string> = { interviewing: 'distributed' }
export const isDrillTrack = (id: string) => id in DRILL_TRACKS
/** Tracks that share another track's lobe: every lobe already has a curriculum track. Interview
 * technique shares distributed systems; the machine-learning track shares MLOps. */
export const SHARED_LOBE: Record<string, string> = { ...DRILL_TRACKS, ml: 'mlops' }
/** The track whose lobe this one shares, or undefined when it has a lobe of its own. */
export const sharedRegion = (id: string): string | undefined => (isRepoTrack(id) ? CODEBASE_REGION : SHARED_LOBE[id])
