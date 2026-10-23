import { Compass } from 'lucide-react'
import { Link } from 'react-router'
import { Button, Empty } from '../components/ui'

/** Any address the app doesn't have: say so, and offer the way back, rather than a blank page. */
export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl px-6 py-16">
      <Empty title="There's no page here">
        <p>The link may be from an older version of the app.</p>
        <div className="mt-4 flex justify-center gap-2">
          <Link to="/">
            <Button variant="primary">Back to Today</Button>
          </Link>
          <Link to="/map">
            <Button>
              <Compass className="h-4 w-4" /> The map
            </Button>
          </Link>
        </div>
      </Empty>
    </div>
  )
}
