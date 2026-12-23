// The subject you're in: each subject is its own space, with its own sessions, Today, Map, Progress,
// Plan and settings. The choice lives in subjectStore.ts (sent with every request); these hooks give
// pages the subject itself, and switching reloads the app into another.
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocation, useNavigate, type NavigateOptions } from 'react-router'
import { api, type SubjectInfo, type SubjectsData } from './api'
import { currentSubject, onSubjectChange, setCurrentSubject } from './subjectStore'

export function useSubjects() {
  return useQuery({ queryKey: ['subjects'], queryFn: () => api.get<SubjectsData>('/subjects') })
}

/** The subject you're in, and the subjects you study (the switcher's list). `subject` is undefined
 * until the list loads, or while the saved choice is one you've since switched off. */
export function useCurrentSubject(): { id: string | null; subject: SubjectInfo | undefined; active: SubjectInfo[] } {
  const id = useSyncExternalStore(onSubjectChange, currentSubject)
  const subjects = useSubjects()
  const active = (subjects.data?.subjects ?? []).filter((s) => s.active)
  return { id, subject: active.find((s) => s.id === id), active }
}

/** Go into another subject, at its Today or at `to`: everything cached was the last one's, so it's all fetched again. */
export function useSwitchSubject() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  return useCallback(
    (id: string, to = '/', how?: NavigateOptions) => {
      if (id === currentSubject()) return
      setCurrentSubject(id)
      void qc.resetQueries()
      navigate(to, how)
      // Start at the top: the phone scrolls the page itself, the computer the page's own column.
      document.scrollingElement?.scrollTo?.(0, 0)
      document.getElementById('content')?.scrollTo?.(0, 0)
    },
    [qc, navigate],
  )
}

type Switch = { id: string; active: boolean }

/** Switching subjects on and off (Welcome, Settings). `isOn` is what you've pressed, at once. The server
 * takes one switch at a time, since each changes the list the one before left. */
export function useSubjectSwitch() {
  const qc = useQueryClient()
  const change = useMutation({
    mutationKey: ['subject-switch'],
    scope: { id: 'subject-switch' },
    meta: { inline: true },
    mutationFn: ({ id, active }: Switch) => api.put(`/subjects/${id}`, { active }),
    onSuccess: (_saved, { id, active }) => {
      if (active && !currentSubject()) setCurrentSubject(id) // you start in the first you choose
      return qc.invalidateQueries()
    },
  })
  const pressed = useMutationState({
    filters: { mutationKey: ['subject-switch'], status: 'pending' },
    select: (m) => m.state.variables as Switch,
  })
  return {
    isOn: (s: SubjectInfo) => pressed.findLast((p) => p.id === s.id)?.active ?? s.active,
    set: (id: string, active: boolean) => change.mutate({ id, active }),
    error: change.error,
  }
}

/** Pages that work before you've chosen a subject: setting up, and reading how it works. */
const WITHOUT_SUBJECT = ['/welcome', '/settings', '/subjects', '/guide']

/** A new install has no subject on, and every other page is about one: go and choose. */
export function useChooseFirst(): boolean {
  const { pathname } = useLocation()
  const subjects = useSubjects()
  const none = !!subjects.data?.subjects && !subjects.data.subjects.some((s) => s.active)
  return none && !WITHOUT_SUBJECT.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

/** Keeps the device in a subject you study (the first, until you choose: also after switching the
 * one you were in off), and the page in its accent colour. Rendered once, by the app's frame. */
export function SubjectKeeper() {
  const qc = useQueryClient()
  const { data } = useSubjects()
  const { id, subject, active } = useCurrentSubject()
  const nothingOn = useRef(false)

  useEffect(() => {
    if (!active.length) {
      nothingOn.current = !!data?.subjects // the list came with none on (it isn't just loading)
      return
    }
    if (active.some((s) => s.id === id)) return
    setCurrentSubject(active[0].id)
    // Your first choice, with nothing on until now: no page has another subject's numbers, and the
    // one you chose it on stays up while it's asked again.
    if (!id && nothingOn.current) void qc.invalidateQueries()
    // Otherwise all that's cached or on its way was asked for no subject (so for every one) or for one
    // now off, and starts again from nothing: invalidating keeps an answer that's still on its way.
    // Not the list of subjects, which is the same in each and just came.
    else void qc.resetQueries({ predicate: (q) => q.queryKey[0] !== 'subjects' })
  }, [active, data, id, qc])

  useEffect(() => {
    const root = document.documentElement
    if (subject) root.dataset.accent = subject.accent
    else delete root.dataset.accent
  }, [subject])

  return null
}
