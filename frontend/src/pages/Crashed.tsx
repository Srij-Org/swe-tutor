import { useRouteError } from 'react-router'
import { Button, ErrorBox, LinkButton, Logo } from '../components/ui'

/** A page threw while drawing. Say so and offer the ways out, rather than a blank window. Inside the
 * layout (`full` off) the top frame and rail stay; if the layout itself failed, this is the whole
 * window. The links load the app afresh, since whatever broke may still be in memory. */
export function CrashedPage({ full = false }: { full?: boolean }) {
  const error = useRouteError()
  return (
    <div className={full ? 'grid min-h-dvh place-items-center bg-bg px-6' : 'px-6 py-16'}>
      <div className="mx-auto w-full max-w-xl">
        {full && (
          <p className="mb-6 flex items-center gap-2 font-display text-sm font-semibold">
            <Logo size={20} /> Personal Tutor
          </p>
        )}
        <h1 className="font-display text-[1.75rem] leading-tight font-medium">This page stopped working</h1>
        <p className="mt-2 mb-5 text-sm text-muted">Your answers and progress are saved. Reloading usually fixes it.</p>
        <ErrorBox error={error} />
        <div className="mt-5 flex gap-2">
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <LinkButton href="/">Back to Today</LinkButton>
        </div>
      </div>
    </div>
  )
}
