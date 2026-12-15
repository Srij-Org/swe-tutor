// Custom sessions ("Study something specific", engine/custom.py): shared by the Study page and the
// end of a custom session.
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { api, type CustomChoice, type CustomStyle } from './api'
import { plural } from './text'

export const CUSTOM_MINUTES_KEY = 'tutor.customMinutes'
export const CUSTOM_MIN = 10
export const CUSTOM_MAX = 180

/** The minutes last chosen for a custom session (apart from the daily length). */
export function savedCustomMinutes(): number {
  try {
    const v = Number(localStorage.getItem(CUSTOM_MINUTES_KEY))
    return v >= CUSTOM_MIN && v <= CUSTOM_MAX ? v : 30
  } catch {
    return 30
  }
}

/** A number of minutes in words: "25 min", "1 h 40 min" (an hour or more to the nearest 5 minutes). */
export function duration(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`
  const rounded = Math.round(minutes / 5) * 5
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

/** How far a custom session is, by its goal's levels: it queues only the next one or two, so its
 * step count says nothing about the whole. */
export function goalText(goal: { total: number; left: number }): string {
  return `${goal.total - goal.left} of ${plural(goal.total, 'level')} learned`
}

/** Starting a custom session: POST /sessions/custom, then open it. */
export function useStartCustom() {
  const navigate = useNavigate()
  return useMutation({
    meta: { inline: true },
    mutationFn: (body: CustomChoice & { minutes: number; style: CustomStyle; make_goals?: boolean; save_as?: string }) =>
      api.post<{ session_id: number; goal: number }>('/sessions/custom', body),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
}
