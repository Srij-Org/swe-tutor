// The end of a session: the brain, in a space of its own above the recap. It gathers as it turns to what you
// learned in the session, then those topics ignite one after another (each flares, throws a burst of sparks, then
// settles at its new heat), with a soft chime when sound is on: about two and a half seconds in all. Sessions show no
// brain otherwise, so this one has its own canvas, with the brain's heat fetched fresh (the session has just changed
// it). Mac only, where the brain is drawn; with Fewer animations it's a still frame, turned to them already.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { api, type BrainData } from '../api'
import { motionAllowed } from '../calm'
import { chime } from '../sound'
import type { BrainScene } from './scene'
import { heatsOf, roomOf } from './stage'

/** At most this many ignite (the rest stay lit at their new heat). */
const MOST = 8
/** How long it takes to gather and turn, and then for them all to ignite. */
const GATHER_MS = 900
const IGNITE_MS = 1600

export function IgniteBrain({ ids, onFail }: { ids: string[]; onFail?: () => void }) {
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 0, refetchOnMount: 'always' })
  // No brain to draw (its data or its code didn't load): say so, and the recap stands without it.
  useEffect(() => {
    if (brain.isError) onFail?.()
  }, [brain.isError, onFail])
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const fresh = brain.data && !brain.isFetching ? brain.data : undefined
  const key = ids.slice(0, MOST).join(',')

  useEffect(() => {
    if (!fresh) return
    let gone = false
    let made: BrainScene | null = null
    const lit = key ? key.split(',') : []
    /** Side on in its space, or turned to what you learned. */
    const place = (scene: BrainScene, turned: boolean, ms: number) => {
      const room = box.current && roomOf(box.current)
      if (room) scene.setFraming({ mode: 'side', room, facing: turned ? lit : undefined }, ms)
    }
    void Promise.all([import('./scene'), import('./layout')]).catch(() => (gone ? null : (onFail?.(), null))).then((loaded) => {
      if (!loaded) return
      const [{ BrainScene }, { place: lay }] = loaded
      if (gone || !canvas.current) return
      const scene = new BrainScene(canvas.current, lay(fresh.tracks, fresh.topics, fresh.edges), heatsOf(fresh), fresh.edges)
      made = scene
      scene.live = motionAllowed()
      if (!scene.live) return place(scene, true, 0)
      place(scene, false, 0)
      place(scene, true, GATHER_MS)
      const gap = scene.ignite(lit, GATHER_MS, IGNITE_MS)
      scene.boot(GATHER_MS, () => chime(lit.length, gap / 1000))
    })
    const resized = () => made && place(made, true, 0)
    window.addEventListener('resize', resized)
    return () => {
      gone = true
      window.removeEventListener('resize', resized)
      made?.dispose()
    }
  }, [fresh, key, onFail])

  return (
    <>
      <canvas ref={canvas} aria-hidden className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
      <div ref={box} aria-hidden className="h-[38vh] w-full" />
    </>
  )
}
