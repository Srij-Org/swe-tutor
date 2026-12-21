// The subject you're in: each subject is its own space, with its own sessions, Today, Map, Progress,
// Plan and settings. The choice lives in subjectStore.ts (sent with every request); these hooks give
// pages the subject itself, and switching reloads the app into another.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router'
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

/** Go into another subject: everything cached was the last one's, so it's all fetched again, from Today. */
export function useSwitchSubject() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  return useCallback(
    (id: string) => {
      if (id === currentSubject()) return
      setCurrentSubject(id)
      void qc.resetQueries()
      navigate('/')
      // Start at the top: the phone scrolls the page itself, the computer the page's own column.
      document.scrollingElement?.scrollTo?.(0, 0)
      document.getElementById('content')?.scrollTo?.(0, 0)
    },
    [qc, navigate],
  )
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
  const { id, subject, active } = useCurrentSubject()

  useEffect(() => {
    if (!active.length || active.some((s) => s.id === id)) return
    setCurrentSubject(active[0].id)
    // What's cached was asked for no subject, or for one now off. On the first choice it's only the
    // Welcome page's, which stays up while it's asked again.
    void (id ? qc.resetQueries() : qc.invalidateQueries())
  }, [active, id, qc])

  useEffect(() => {
    const root = document.documentElement
    if (subject) root.dataset.accent = subject.accent
    else delete root.dataset.accent
  }, [subject])

  return null
}
