import { Laptop } from 'lucide-react'
import { Link } from 'react-router'

/** A page the phone doesn't have (the map, library, projects, settings...): it's on the Mac. */
export function OnYourMacPage() {
  return (
    <div className="space-y-3 py-16 text-center">
      <Laptop className="mx-auto h-10 w-10 text-muted" />
      <h1 className="text-xl font-semibold">That's on your Mac</h1>
      <p className="text-sm text-muted">The phone does reviews and shows how you're doing; lessons, code and projects live on the Mac.</p>
      <Link to="/" className="inline-block text-accent underline">
        Back to reviews
      </Link>
    </div>
  )
}
