// The end of a session: the brain above the recap. It gathers, then each topic you learned in the
// session ignites in turn (it flares, throws a burst of sparks, then settles at its new heat), with a soft
// chime when sound is on. Sessions show no brain otherwise, so this one has its own canvas, with the
// brain's heat fetched fresh (the session has just changed it). Mac only, where the brain is drawn;
// a still frame with Fewer animations.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { api, type BrainData } from '../api'
import { motionAllowed } from '../calm'
import { chime } from '../sound'
import { IGNITE } from './framing'
import { heatsOf } from './stage'

/** At most this many ignite (the rest stay lit at their new heat). */
const MOST = 8

export function IgniteBrain({ ids, onFail }: { ids: string[]; onFail?: () => void }) {
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 0, refetchOnMount: 'always' })
  // No brain to draw (its data or its code didn't load): say so, and the recap stands without it.
  useEffect(() => {
    if (brain.isError) onFail?.()
  }, [brain.isError, onFail])
  const canvas = useRef<HTMLCanvasElement>(null)
  const fresh = brain.data && !brain.isFetching ? brain.data : undefined
  const key = ids.slice(0, MOST).join(',')

  useEffect(() => {
    if (!fresh) return
    let gone = false
    let made: import('./scene').BrainScene | null = null
    void Promise.all([import('./scene'), import('./layout')]).catch(() => (gone ? null : (onFail?.(), null))).then((loaded) => {
      if (!loaded) return
      const [{ BrainScene }, { place }] = loaded
      if (gone || !canvas.current) return
      const scene = new BrainScene(canvas.current, place(fresh.tracks, fresh.topics, fresh.edges), heatsOf(fresh), fresh.edges)
      made = scene
      scene.live = motionAllowed()
      scene.setFraming(IGNITE, false)
      if (!scene.live) return
      const lit = key ? key.split(',') : []
      scene.boot(1300, () => {
        scene.ignite(lit)
        chime(lit.length)
      })
    })
    return () => {
      gone = true
      made?.dispose()
    }
  }, [fresh, key, onFail])

  return <canvas ref={canvas} aria-hidden className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
}
