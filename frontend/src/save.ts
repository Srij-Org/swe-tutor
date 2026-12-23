// Changes that save as you make them. The page shows a change at once and the next is built on it, so two quick
// ones both count; the server takes them one at a time, in the order you made them, and has the last word.
import { hashKey, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { islandError } from './components/Island'

export function useSave<Data, Change, Answer>({ key, send, shown, saved, affects = [] }: {
  /** The query whose data you change. */
  key: QueryKey
  send: (change: Change) => Promise<Answer>
  /** The data with a change made. */
  shown: (data: Data, change: Change) => Data
  /** The data as the server now has it, from its answer. */
  saved: (data: Data, answer: Answer) => Data
  /** Other queries to ask for again once it's saved. */
  affects?: QueryKey[]
}) {
  const qc = useQueryClient()
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])
  const update = (to: (data: Data) => Data) => qc.setQueryData<Data>(key, (d) => d && to(d))
  return useMutation({
    mutationKey: key,
    scope: { id: key.join('/') },
    meta: { inline: true },
    mutationFn: send,
    onMutate: async (change: Change) => {
      // Asked for before the change, it would take it back. (With none here yet it's for something else: another
      // subject, say, which you've gone to since the change.)
      if (qc.getQueryData(key)) await qc.cancelQueries({ queryKey: key, exact: true })
      const before = qc.getQueryData<Data>(key)
      update((d) => shown(d, change))
      return { before, after: qc.getQueryData<Data>(key) }
    },
    onSuccess: (answer) => {
      // Not while a later change waits its turn: this answer hasn't got it.
      if (qc.isMutating({ mutationKey: key, exact: true }) === 1) update((d) => saved(d, answer))
      // (Not this one's own data, which the answer had: asked for now, it could come back without a later change.)
      for (const queryKey of affects) void qc.invalidateQueries({ queryKey, predicate: (q) => q.queryHash !== hashKey(key) })
    },
    onError: (error, _change, was) => {
      // As it was, even if the server can't be asked, unless something has changed it since.
      if (was && qc.getQueryData(key) === was.after) qc.setQueryData(key, was.before)
      if (!here.current) islandError(error) // what would have said so beside it has gone
      return qc.invalidateQueries({ queryKey: key, exact: true })
    },
  })
}
