import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/unbounded'
import { createBrowserRouter, createRoutesFromElements, Route } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { Layout } from './components/Layout'
import { Moved } from './components/Moved'
import type { Feature } from './components/nav'
import { NeedsFeature } from './components/NeedsFeature'
import { calmSaved, setCalm } from './calm'
import { applyTheme } from './theme'
import { IslandHost } from './components/Island'
import { heldEnter } from './focus'
import { openWhenReady } from './transitions'
import './index.css'
import { freshAfterUpdate } from './build'
import { fetchCode, fetchTheRest, openAt, page } from './pageCode'
import { CrashedPage } from './pages/Crashed'
import { NotFoundPage } from './pages/NotFound'
import { CLOUD } from './mode'
import { prefetchOnIntent, prefetchPage } from './prefetch'
import { queryClient } from './queryClient'
import { PhoneLayout } from './components/phone/PhoneLayout'

if (calmSaved()) setCalm(true)
applyTheme()

/** A page only some subjects have. */
const needs = (feature: Feature, load: () => Promise<ReactElement>) => page(async () => <NeedsFeature feature={feature}>{await load()}</NeedsFeature>)

/** The phone's deployment: reviews, and reading how you're doing. */
const PHONE_ROUTES = (
  <>
    <Route path="/login" lazy={page(() => import('./pages/phone/Login').then((m) => <m.LoginPage />))} />
    <Route path="/session/:id" lazy={page(() => import('./pages/Session').then((m) => <m.SessionPage />))} />
    <Route element={<PhoneLayout />}>
      <Route errorElement={<CrashedPage />}>
        <Route index lazy={page(() => import('./pages/phone/PocketToday').then((m) => <m.PocketTodayPage />))} />
        <Route path="/progress" lazy={page(() => import('./pages/Progress').then((m) => <m.ProgressPage />))} />
        <Route path="/topics" lazy={page(() => import('./pages/phone/Topics').then((m) => <m.TopicsPage />))} />
        <Route path="/topic/:id" lazy={page(() => import('./pages/TopicPage').then((m) => <m.TopicPage />))} />
        <Route path="/stats" lazy={page(() => import('./pages/Stats').then((m) => <m.StatsPage />))} />
        <Route path="/more" lazy={page(() => import('./pages/phone/More').then((m) => <m.MorePage />))} />
        <Route path="*" lazy={page(() => import('./pages/phone/OnYourMac').then((m) => <m.OnYourMacPage />))} />
      </Route>
    </Route>
  </>
)

const MAC_ROUTES = (
  <>
    <Route path="/session/:id" lazy={page(() => import('./pages/Session').then((m) => <m.SessionPage />))} />
    <Route element={<Layout />}>
      <Route errorElement={<CrashedPage />}>
        <Route index lazy={page(() => import('./pages/Today').then((m) => <m.TodayPage />))} />
        <Route path="/welcome" lazy={page(() => import('./pages/Welcome').then((m) => <m.WelcomePage />))} />
        <Route path="/map" lazy={page(() => import('./pages/MapPage').then((m) => <m.MapPage />))} />
        <Route path="/topic/:id" lazy={page(() => import('./pages/TopicPage').then((m) => <m.TopicPage />))} />
        <Route path="/practice" element={<Moved to="/practice/library" />} />
        <Route path="/practice/:tab" lazy={page(() => import('./pages/Practice').then((m) => <m.PracticePage />))} />
        <Route path="/progress" lazy={page(() => import('./pages/Progress').then((m) => <m.ProgressHub />))} />
        <Route path="/progress/:tab" lazy={page(() => import('./pages/Progress').then((m) => <m.ProgressHub />))} />
        {/* Old addresses, kept working: the pages moved into Practice and Progress. */}
        <Route path="/library" element={<Moved to="/practice/library" />} />
        <Route path="/projects" element={<Moved to="/practice/projects" />} />
        <Route path="/stats" element={<Moved to="/progress/memory" />} />
        <Route path="/plan" element={<Moved to="/plan/rhythm" />} />
        <Route path="/plan/:section" lazy={page(() => import('./pages/Plan').then((m) => <m.PlanPage />))} />
        <Route path="/study" lazy={page(() => import('./pages/Study').then((m) => <m.StudyPage />))} />
        <Route path="/settings" element={<Moved to="/settings/claude" />} />
        <Route path="/settings/:section" lazy={page(() => import('./pages/Settings').then((m) => <m.SettingsPage />))} />
        <Route path="/subjects/new" lazy={page(() => import('./pages/SubjectWizard').then((m) => <m.SubjectWizardPage />))} />
        <Route path="/guide" lazy={page(() => import('./pages/Guide').then((m) => <m.GuidePage />))} />
        <Route path="/subjects/drafts/:slug" lazy={page(() => import('./pages/SubjectWizard').then((m) => <m.SubjectWizardPage />))} />
        <Route path="/interviews" lazy={needs('interviews', () => import('./pages/Interviews').then((m) => <m.InterviewsPage />))} />
        <Route path="/interviews/practice" lazy={needs('interviews', () => import('./pages/Interviews').then((m) => <m.InterviewsPage tab="practice" />))} />
        <Route path="/interviews/cv" lazy={needs('interviews', () => import('./pages/Interviews').then((m) => <m.InterviewsPage tab="cv" />))} />
        <Route path="/interviews/:id" lazy={needs('interviews', () => import('./pages/Application').then((m) => <m.ApplicationPage />))} />
        <Route path="/codebases" element={<Moved to="/practice/codebases" />} />
        <Route path="/codebases/:slug" lazy={needs('codebases', () => import('./pages/Codebase').then((m) => <m.CodebasePage />))} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Route>
  </>
)

/** A page that throws shows the crash page inside its layout (the top frame and rail stay); a throw in
 * a layout or a session takes the whole window. Nothing ever leaves a blank screen. */
const ROUTES = <Route errorElement={<CrashedPage full />}>{CLOUD ? PHONE_ROUTES : MAC_ROUTES}</Route>

// A data router: every navigation goes through its one `navigate`. Each page's code and data are fetched
// before the page changes (and when you point at a link to it), so pages come in with their content rather
// than a skeleton.
const routes = createRoutesFromElements(ROUTES)
const prepare = (path: string) => {
  const waits = [fetchCode(routes, path), prefetchPage(path)].filter((wait) => wait !== undefined)
  return waits.length ? Promise.all(waits) : undefined
}
prefetchOnIntent(prepare)
window.addEventListener('keydown', heldEnter, true)

// How long the phone's first page has to settle before the others' code follows it.
const SETTLED_MS = 3000

function start() {
  const router = freshAfterUpdate(openWhenReady(createBrowserRouter(routes), prepare), queryClient)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <IslandHost />
      </QueryClientProvider>
    </StrictMode>,
  )
  // A tap on the phone then doesn't wait on the connection. (On the Mac the files are next door.)
  if (CLOUD) window.setTimeout(() => void fetchTheRest(routes), SETTLED_MS)
}

// The first page's data is asked for alongside its code. (Not `await`: a page's file shares code with this one, and
// would wait for this one to finish while this one waited for it.)
void prefetchPage(window.location.pathname)
void openAt(routes, window.location.pathname).then(start)
