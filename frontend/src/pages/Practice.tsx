// Practice: the things to work on beyond the daily session, in one place. Library (resources and
// LeetCode), Projects (builds in your own folder), Codebases (real code to read and change) and Labs
// (practice that runs for real, such as SQL).
// Interviews stay their own place: they have a different goal.
import { Navigate, useLocation, useParams } from 'react-router'
import { PageTabs } from '../components/PageTabs'
import { CodebasesPage } from './Codebases'
import { LabsPage } from './Labs'
import { LibraryPage } from './Library'
import { ProjectsPage } from './Projects'

const TABS = [
  { to: '/practice/library', label: 'Library' },
  { to: '/practice/projects', label: 'Projects' },
  { to: '/practice/codebases', label: 'Codebases' },
  { to: '/practice/labs', label: 'Labs' },
]

export function PracticePage() {
  const { tab } = useParams()
  const page = tab === 'library' ? <LibraryPage /> : tab === 'projects' ? <ProjectsPage /> : tab === 'codebases' ? <CodebasesPage /> : tab === 'labs' ? <LabsPage /> : null
  if (!page) return <Navigate to="/practice/library" replace />
  return (
    <>
      <PageTabs label="Practice" tabs={TABS} />
      {page}
    </>
  )
}

/** An old address: the same page in its new home, with its ?query kept. */
export function Moved({ to }: { to: string }) {
  const { search } = useLocation()
  return <Navigate to={`${to}${search}`} replace />
}
