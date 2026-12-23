// Which subject this device is in. Each subject is its own space (the server scopes every request to
// it: src/swe_tutor/scope.py), so the choice is sent with every call (api.ts) and kept on this device:
// the Mac and the phone can each be in a different one. No imports, so api.ts can use it.

export const SUBJECT_KEY = 'tutor.subject'
export const SUBJECT_HEADER = 'X-Tutor-Subject'

function read(): string | null {
  try {
    return localStorage.getItem(SUBJECT_KEY)
  } catch {
    return null
  }
}

let current: string | null = read()
const listeners = new Set<() => void>()

/** The subject this device is in; null until one is chosen (every subject you study, as before). */
export function currentSubject(): string | null {
  return current
}

export function setCurrentSubject(id: string | null) {
  if (id === current) return
  current = id
  try {
    if (id) localStorage.setItem(SUBJECT_KEY, id)
    else localStorage.removeItem(SUBJECT_KEY)
  } catch {
    // private mode: lasts until the page closes
  }
  for (const listen of listeners) listen()
}

export function onSubjectChange(listen: () => void): () => void {
  listeners.add(listen)
  return () => listeners.delete(listen)
}

/** The header that says which subject a request is in, when there is one: the one you're in now, or the one a change
 * was made in. */
export function subjectHeader(id = current): Record<string, string> {
  return id ? { [SUBJECT_HEADER]: id } : {}
}

/** For tests: forget the choice, as a fresh device. */
export function resetSubject() {
  current = read()
}
