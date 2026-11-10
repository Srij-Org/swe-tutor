import { MutationCache, QueryClient } from '@tanstack/react-query'
import { islandError } from './components/Island'

declare module '@tanstack/react-query' {
  interface Register {
    /** `inline`: this action draws its own error where it was pressed, so nothing is announced. */
    mutationMeta: { inline?: boolean }
  }
}

/** An action that fails always says so. One that doesn't draw its error beside its button (most
 * small ones: focus, sync, test out) raises it as an island message. */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      if (!mutation.meta?.inline) islandError(error)
    },
  }),
})
