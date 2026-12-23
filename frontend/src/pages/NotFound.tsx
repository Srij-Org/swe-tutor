import { Compass } from 'lucide-react'
import { Empty, LinkButton } from '../components/ui'
import { useTitle } from '../title'

/** Any address the app doesn't have: say so, and offer the way back, rather than a blank page. */
export function NotFoundPage() {
  useTitle('Page not found')
  return (
    <div className="mx-auto max-w-xl px-6 py-16">
      <Empty title="There's no page here">
        <p>The link may be from an older version of the app.</p>
        <div className="mt-4 flex justify-center gap-2">
          <LinkButton variant="primary" to="/">
            Back to Today
          </LinkButton>
          <LinkButton to="/map">
            <Compass className="h-4 w-4" /> The map
          </LinkButton>
        </div>
      </Empty>
    </div>
  )
}
