import { Laptop } from 'lucide-react'
import { Link } from 'react-router'
import { useTitle } from '../../title'

/** A page the phone doesn't have (the map, library, projects, settings...): it's on your computer. */
export function OnYourMacPage() {
  useTitle('On your computer')
  return (
    <div className="space-y-3 py-16 text-center">
      <Laptop className="mx-auto h-10 w-10 text-muted" />
      <h1 className="text-xl font-semibold">That's on your computer</h1>
      <p className="text-sm text-muted">The phone does reviews and shows how you're doing; lessons and longer practice live on your computer.</p>
      <Link to="/" className="inline-block text-accent underline">
        Back to reviews
      </Link>
    </div>
  )
}
