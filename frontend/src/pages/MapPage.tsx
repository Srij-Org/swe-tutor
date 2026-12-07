import { useQuery } from '@tanstack/react-query'
import '@xyflow/react/dist/style.css'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, type GraphData } from '../api'
import { useBrainDrawable } from '../brain/stage'
import { BrainMap } from '../components/map/BrainMap'
import { typing } from '../focus'
import { KnowledgeGraph } from '../components/map/KnowledgeGraph'
import { Loading, PageError, PageHeader, Segmented } from '../components/ui'
import { filterGraph, SubjectPicker, useSubjectFilter } from '../subjectFilter'

/** The knowledge map: your brain in 3D where it can be drawn, and the flat prerequisite graph (T
 * switches; the graph is the only view without WebGL or in the light theme). `?track=` is a region
 * picked from its regions: the brain flies to its lobe, the graph opens on that track. */
export function MapPage() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const drawable = useBrainDrawable()
  const [flat, setFlat] = useState(false)
  const [params, setParams] = useSearchParams()
  const track = params.get('track')
  const brain = drawable && !flat
  const filter = useSubjectFilter()

  useEffect(() => {
    if (!drawable) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 't' && e.key !== 'T') || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
      setFlat((f) => !f)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawable])

  if (graph.isLoading) return <Loading shape="full" label="Loading the map…" />
  if (graph.error) return <PageError error={graph.error} onRetry={() => graph.refetch()} />
  const g = filterGraph(graph.data!, filter.subject)
  const view = (drawable || filter.active.length > 1) && (
    <span className="inline-flex flex-wrap items-center gap-2">
      <SubjectPicker filter={filter} />
      {drawable && (<>
      <Segmented
        label="Map view"
        size="sm"
        value={brain ? 'brain' : 'graph'}
        onChange={(v) => setFlat(v === 'graph')}
        options={[
          { value: 'brain', label: 'Brain' },
          { value: 'graph', label: 'Graph' },
        ]}
      />
      <kbd className="max-sm:hidden">T</kbd>
      </>)}
    </span>
  )
  if (brain) return <BrainMap g={g} track={track} onRegion={(id) => setParams(id ? { track: id } : {})} view={view} />
  return (
    <div className="px-6 py-8">
      <PageHeader
        title="Map"
        subtitle="Every topic in your curriculum and what it needs. Click a topic for details."
        actions={view || undefined}
      />
      <KnowledgeGraph key={`${filter.subject ?? 'all'}:${track ?? 'mine'}`} g={g} track={track} />
    </div>
  )
}
