import { useEffect, useState } from 'react'
import { useRouteError } from 'react-router'
import { isMissingFile } from '../api'
import { Button, ErrorBox, LinkButton, Logo, Spinner } from '../components/ui'

// When a page last reloaded by itself, in this tab: not again this soon, or it could go round for ever.
const RELOADED = 'tutor.reloaded'
const AGAIN_MS = 60_000

function reloadsItself(error: unknown): boolean {
  if (!isMissingFile(error) || !navigator.onLine) return false
  try {
    return Date.now() - Number(sessionStorage.getItem(RELOADED)) > AGAIN_MS
  } catch {
    return false // nowhere to note that it has
  }
}

const reloadPage = () => window.location.reload()

/** A page threw while drawing, or its code couldn't be had. Say so and offer the ways out, rather than a blank window.
 * Code that's missing has usually gone with an update, so the new version loads by itself, at the page you asked for.
 * Inside the layout (`full` off) the top frame and rail stay; if the layout itself failed, this is the whole
 * window. The links load the app afresh, since whatever broke may still be in memory. */
export function CrashedPage({ full = false, reload = reloadPage }: { full?: boolean; reload?: () => void }) {
  const error = useRouteError()
  const missing = isMissingFile(error)
  const [leaving] = useState(() => reloadsItself(error))
  useEffect(() => {
    if (!leaving) return
    sessionStorage.setItem(RELOADED, String(Date.now()))
    reload()
  }, [leaving, reload])
  return (
    <div className={full ? 'grid min-h-dvh place-items-center bg-bg px-6' : 'px-6 py-16'}>
      <div className="mx-auto w-full max-w-xl">
        {full && (
          <p className="mb-6 flex items-center gap-2 font-display text-sm font-semibold">
            <Logo size={20} /> Personal Tutor
          </p>
        )}
        {leaving ? (
          <Spinner label="Loading the new version" />
        ) : (
          <>
            <h1 className="font-display text-[1.75rem] leading-tight font-medium">{missing ? "This page didn't load" : 'This page stopped working'}</h1>
            <p className="mt-2 mb-5 text-sm text-muted">
              Your answers and progress are saved. {missing ? 'Check your connection, then reload.' : 'Reloading usually fixes it.'}
            </p>
            {!missing && <ErrorBox error={error} />}
            <div className="mt-5 flex gap-2">
              <Button variant="primary" onClick={reload}>
                Reload
              </Button>
              <LinkButton href="/">Back to Today</LinkButton>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
