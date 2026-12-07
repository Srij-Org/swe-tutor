// Which subject the Map and Progress show, when you study more than one. Remembered on this computer;
// "All" (null) until you pick one. Only those two pages filter: sessions mix your subjects by the
// time you gave each (Settings → Your subjects).
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type GraphData, type SubjectsData } from './api'
import { Segmented } from './components/ui'
import { CLOUD } from './mode'

export const SUBJECT_KEY = 'tutor.subject'

function saved(): string | null {
  try {
    return localStorage.getItem(SUBJECT_KEY)
  } catch {
    return null
  }
}

/** The subject picked (null for all) and your active subjects; a pick of a subject you've since
 * switched off reads as all. */
export function useSubjectFilter() {
  const subjects = useQuery({ queryKey: ['subjects'], queryFn: () => api.get<SubjectsData>('/subjects'), enabled: !CLOUD })
  const active = (subjects.data?.subjects ?? []).filter((s) => s.active)
  const [picked, setPicked] = useState(saved)
  const subject = active.length > 1 && active.some((s) => s.id === picked) ? picked : null
  const set = (id: string | null) => {
    setPicked(id)
    try {
      if (id) localStorage.setItem(SUBJECT_KEY, id)
      else localStorage.removeItem(SUBJECT_KEY)
    } catch {
      // private mode: the pick lasts until the page closes
    }
  }
  return { subject, set, active }
}

/** A track belongs to the picked subject (tracks from an older server, with no subject, always do). */
export function inSubject(track: { subject_id?: string }, subject: string | null) {
  return !subject || !track.subject_id || track.subject_id === subject
}

/** The graph cut to one subject's tracks, their topics and the links between them. */
export function filterGraph(g: GraphData, subject: string | null): GraphData {
  if (!subject) return g
  const tracks = g.tracks.filter((t) => inSubject(t, subject))
  const ids = new Set(tracks.map((t) => t.id))
  const topics = g.topics.filter((t) => ids.has(t.track_id))
  const kept = new Set(topics.map((t) => t.id))
  return { tracks, topics, edges: g.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) }
}

/** The picker, shown only when you study more than one subject. */
export function SubjectPicker({ filter }: { filter: ReturnType<typeof useSubjectFilter> }) {
  if (filter.active.length < 2) return null
  return (
    <Segmented<string>
      size="sm"
      label="Subject shown"
      value={filter.subject ?? 'all'}
      onChange={(v) => filter.set(v === 'all' ? null : v)}
      options={[{ value: 'all', label: 'All' }, ...filter.active.map((s) => ({ value: s.id, label: s.name }))]}
    />
  )
}
