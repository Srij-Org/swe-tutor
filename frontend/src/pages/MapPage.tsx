import { useQuery } from '@tanstack/react-query'
import '@xyflow/react/dist/style.css'
import { useEffectEvent, useLayoutEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, type GraphData } from '../api'
import { claimBrain, useBrainDrawable, useBrainRetry } from '../brain/stage'
import { BrainMap } from '../components/map/BrainMap'
import { typing, usePageKeys } from '../focus'
import { KnowledgeGraph } from '../components/map/KnowledgeGraph'
import { ErrorBox, Loading, PageError, PageHeader, Segmented } from '../components/ui'

/** The knowledge map: your brain in 3D where it can be drawn, and the flat prerequisite graph (T
 * switches; the graph is the only view without WebGL, and stands in if the brain doesn't load).
 * `?track=` is a region picked from its regions: the brain flies to its lobe, the graph opens on that
 * track. */
export function MapPage() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const drawable = useBrainDrawable()
  const [flat, setFlat] = useState(false)
  const [params, setParams] = useSearchParams()
  const track = params.get('track')
  const retry = useBrainRetry()

  // Hold the brain while it's the view: whole and free to turn, or in at the region asked for. From the moment the
  // page opens (not once its topics have loaded), so the brain comes straight here from the page before.
  const inBrain = drawable && !flat && !retry && !graph.error
  const hold = useEffectEvent(() => claimBrain({ framing: { mode: 'orbit', lobe: track ?? undefined } }))
  useLayoutEffect(() => (inBrain ? hold() : undefined), [inBrain])

  usePageKeys((e) => {
    if ((e.key !== 't' && e.key !== 'T') || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
    setFlat((f) => !f)
  }, drawable)

  if (graph.isLoading) return <Loading shape="full" label="Loading the map…" />
  if (graph.error) return <PageError error={graph.error} onRetry={() => graph.refetch()} />
  // Only the subject you're in: the server answers for it alone (subject.tsx).
  const g = graph.data!
  const view = drawable && (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Segmented
        label="Map view"
        size="sm"
        value={flat ? 'graph' : 'brain'}
        onChange={(v) => setFlat(v === 'graph')}
        options={[
          { value: 'brain', label: 'Brain' },
          { value: 'graph', label: 'Graph' },
        ]}
      />
      <kbd className="max-sm:hidden">T</kbd>
    </span>
  )
  if (inBrain) return <BrainMap g={g} track={track} onRegion={(id) => setParams(id ? { track: id } : {})} view={view} />
  return (
    <div className="px-6 py-8">
      <PageHeader
        title="Map"
        subtitle="Every topic in your curriculum and what it needs. Click a topic for details."
        actions={view || undefined}
      />
      {retry && !flat && (
        <div className="mb-4">
          <ErrorBox error="The brain didn't load, so here's the graph." onRetry={retry} />
        </div>
      )}
      <KnowledgeGraph key={track ?? 'mine'} g={g} track={track} />
    </div>
  )
}
