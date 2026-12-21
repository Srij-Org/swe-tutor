// Practice: the things to work on beyond the daily session, in one place. Library (resources),
// LeetCode (problems by pattern), Projects (builds in your own folder), Codebases (real code to read and change) and Labs
// (practice that runs for real, such as SQL).
// Interviews stay their own place: they have a different goal.
import { Navigate, useLocation, useParams } from 'react-router'
import { useFeatures, type Feature } from '../components/nav'
import { NeedsFeature } from '../components/NeedsFeature'
import { PageTabs } from '../components/PageTabs'
import { CodebasesPage } from './Codebases'
import { LabsPage } from './Labs'
import { LeetCodePage, LibraryPage } from './Library'
import { ProjectsPage } from './Projects'

const TABS: { to: string; label: string; feature?: Feature }[] = [
  { to: '/practice/library', label: 'Library' },
  { to: '/practice/leetcode', label: 'LeetCode', feature: 'leetcode' },
  { to: '/practice/projects', label: 'Projects', feature: 'projects' },
  { to: '/practice/codebases', label: 'Codebases', feature: 'codebases' },
  { to: '/practice/labs', label: 'Labs', feature: 'labs' },
]

export function PracticePage() {
  const { tab } = useParams()
  const { search } = useLocation()
  const shows = useFeatures()
  // LeetCode was a section of the Library (?tab=leetcode): that address opens its own tab now.
  if (tab === 'library' && new URLSearchParams(search).get('tab') === 'leetcode') return <Navigate to="/practice/leetcode" replace />
  const page = tab === 'library' ? <LibraryPage /> : tab === 'leetcode' ? <LeetCodePage /> : tab === 'projects' ? <ProjectsPage /> : tab === 'codebases' ? <CodebasesPage /> : tab === 'labs' ? <LabsPage /> : null
  if (!page) return <Navigate to="/practice/library" replace />
  return (
    <>
      <PageTabs label="Practice" tabs={TABS.filter(shows)} />
      <NeedsFeature feature={TABS.find((t) => t.to.endsWith(`/${tab}`))?.feature}>{page}</NeedsFeature>
    </>
  )
}

/** An old address: the same page in its new home, with its ?query kept. */
export function Moved({ to }: { to: string }) {
  const { search } = useLocation()
  return <Navigate to={`${to}${search}`} replace />
}
