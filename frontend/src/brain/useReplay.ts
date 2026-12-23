// Scrubbing the brain through past days (the Map's last week, Progress's whole history). The brain
// shows the day scrubbed to, and today's again at the end, or when the page closes. Play steps
// through every day from the first.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrainData } from '../api'
import { heatsOn, type BrainHistory } from './replay'
import { heatsOf, useBrainScene } from './stage'

export function useReplay(brain: BrainData | undefined, history: BrainHistory | undefined, days: string[], stepMs: number) {
  const scene = useBrainScene()
  const last = days.length - 1
  // The day picked (an index into `days`), or null for now: the last day, with today's heat.
  const [pick, setPick] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const timer = useRef(0)
  const at = pick === null ? last : Math.min(pick, last)

  // From one day to the next the heat eases, but is there before the day after is due.
  const ms = Math.min(stepMs, 200)
  useEffect(() => {
    if (!scene || !brain || !history || at < 0 || at >= last) return
    scene.setHeats(heatsOn(brain, history, days[at]), ms)
    return () => scene.setHeats(heatsOf(brain), ms)
  }, [scene, brain, history, days, at, last, ms])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const stop = useCallback(() => {
    window.clearTimeout(timer.current)
    setPlaying(false)
  }, [])
  const play = () => {
    window.clearTimeout(timer.current)
    let a = 0
    setPick(0)
    setPlaying(true)
    const step = () => {
      a += 1
      if (a < last) {
        setPick(a)
        timer.current = window.setTimeout(step, stepMs)
      } else {
        setPick(null)
        setPlaying(false)
      }
    }
    timer.current = window.setTimeout(step, stepMs + 300) // a beat on the first day before it moves
  }
  const scrub = (i: number) => {
    stop()
    setPick(i >= last ? null : i)
  }
  return { at, playing, play, stop, scrub }
}
