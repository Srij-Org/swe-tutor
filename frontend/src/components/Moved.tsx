import { Navigate, useLocation } from 'react-router'

/** An old address: the same page in its new home, with its ?query kept. */
export function Moved({ to }: { to: string }) {
  const { search } = useLocation()
  return <Navigate to={`${to}${search}`} replace />
}
