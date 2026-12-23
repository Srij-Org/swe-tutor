import { MutationCache, QueryClient, type Query } from '@tanstack/react-query'
import { lastChange } from './api'
import { islandError } from './components/Island'

declare module '@tanstack/react-query' {
  interface Register {
    /** `inline`: this action draws its own error where it was pressed, so nothing is announced. */
    mutationMeta: { inline?: boolean }
  }
}

/** What arrived in the last few seconds is still right, unless something was changed since, or as it was on its way. So a
 * page shows what was fetched when you pointed at its link (prefetch.ts), rather than ask for it all again as it opens. */
const FRESH_MS = 10_000
const ON_ITS_WAY_MS = 2_000
const freshFor = ({ state }: Query) => (state.dataUpdatedAt > lastChange() + ON_ITS_WAY_MS ? FRESH_MS : 0)

/** An action that fails always says so. One that doesn't draw its error beside its button (most
 * small ones: focus, sync, test out) raises it as an island message. */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: freshFor } },
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      if (!mutation.meta?.inline) islandError(error)
    },
  }),
})
