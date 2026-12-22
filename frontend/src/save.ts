// Changes that save as you make them. The page shows a change at once and the next is built on it, so two quick
// ones both count; the server takes them one at a time, in the order you made them, and has the last word.
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'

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
  const update = (to: (data: Data) => Data) => qc.setQueryData<Data>(key, (d) => d && to(d))
  return useMutation({
    mutationKey: key,
    scope: { id: key.join('/') },
    meta: { inline: true },
    mutationFn: send,
    onMutate: async (change: Change) => {
      await qc.cancelQueries({ queryKey: key, exact: true }) // asked for before the change: it would take it back
      update((d) => shown(d, change))
    },
    onSuccess: (answer) => {
      // Not while a later change waits its turn: this answer hasn't got it.
      if (qc.isMutating({ mutationKey: key, exact: true }) === 1) update((d) => saved(d, answer))
      for (const queryKey of affects) void qc.invalidateQueries({ queryKey })
    },
    onError: () => qc.invalidateQueries({ queryKey: key, exact: true }),
  })
}
