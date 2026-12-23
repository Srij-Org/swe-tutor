import { useQueryClient, type Query } from '@tanstack/react-query'
import { useEffect, useEffectEvent } from 'react'
import { useLocation } from 'react-router'
import { untilSettled, useKept } from './kept'

/** Something the page doesn't have yet, which takes up room once it does. */
const firstLoad = { predicate: (q: Query) => q.state.data === undefined }

/** An address that ends in #`id` opens the page at that part of it, and keeps it there while what's above it loads. For
 * what renders the part (or the page it will be on). Once for each time you ask: coming Back finds your place.
 * `onArrive` opens it, if it's shut. */
export function useAnchor(id: string, { onArrive }: { onArrive?: () => void } = {}) {
  const { hash, key } = useLocation()
  const qc = useQueryClient()
  const [went, setWent] = useKept<string[]>(`at ${id}`, [])
  const here = !!id && decodeURIComponent(hash.slice(1)) === id
  const arrive = useEffectEvent(() => {
    if (went.includes(key)) return false
    setWent([...went, key])
    onArrive?.()
    return true
  })
  useEffect(() => {
    if (!here || !arrive()) return
    let looks = 0
    return untilSettled(() => {
      document.getElementById(id)?.scrollIntoView({ block: 'start' })
      return looks++ > 0 && !qc.isFetching(firstLoad) // (the first look is before the page has asked for anything)
    })
  }, [here, id, key, qc])
}
