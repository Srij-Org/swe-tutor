// A page only some subjects have (Interviews, a codebase, LeetCode...): opened by address or bookmark
// while you're in a subject without it, it leads to Practice's Library, which every subject has.
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Navigate } from 'react-router'
import { api, type StatusData } from '../api'
import type { Feature } from './nav'

export function NeedsFeature({ feature, children }: { feature?: Feature; children: ReactNode }) {
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  if (!feature || status.isError) return children // the app's own error banner says what's wrong
  if (!status.data) return null
  return status.data.features?.includes(feature) ? children : <Navigate to="/practice/library" replace />
}
