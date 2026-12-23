import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/unbounded'
import { createBrowserRouter, createRoutesFromElements, Route } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { Layout } from './components/Layout'
import { NeedsFeature } from './components/NeedsFeature'
import { calmSaved, setCalm } from './calm'
import { applyTheme } from './theme'
import { IslandHost } from './components/Island'
import { heldEnter } from './focus'
import { openWhenReady } from './transitions'
import './index.css'
import { freshAfterUpdate } from './build'
import { ApplicationPage } from './pages/Application'
import { CrashedPage } from './pages/Crashed'
import { CodebasePage } from './pages/Codebase'
import { InterviewsPage } from './pages/Interviews'
import { MapPage } from './pages/MapPage'
import { PlanPage } from './pages/Plan'
import { NotFoundPage } from './pages/NotFound'
import { SessionPage } from './pages/Session'
import { SettingsPage } from './pages/Settings'
import { StudyPage } from './pages/Study'
import { SubjectWizardPage } from './pages/SubjectWizard'
import { GuidePage } from './pages/Guide'
import { StatsPage } from './pages/Stats'
import { ProgressHub, ProgressPage } from './pages/Progress'
import { Moved, PracticePage } from './pages/Practice'
import { TodayPage } from './pages/Today'
import { TopicPage } from './pages/TopicPage'
import { WelcomePage } from './pages/Welcome'
import { CLOUD } from './mode'
import { prefetchOnIntent, prefetchPage } from './prefetch'
import { queryClient } from './queryClient'
import { PhoneLayout } from './components/phone/PhoneLayout'
import { LoginPage } from './pages/phone/Login'
import { MorePage } from './pages/phone/More'
import { OnYourMacPage } from './pages/phone/OnYourMac'
import { PocketTodayPage } from './pages/phone/PocketToday'
import { TopicsPage } from './pages/phone/Topics'

if (calmSaved()) setCalm(true)
applyTheme()


/** The phone's deployment: reviews, and reading how you're doing. */
const PHONE_ROUTES = (
  <>
    <Route path="/login" element={<LoginPage />} />
    <Route path="/session/:id" element={<SessionPage />} />
    <Route element={<PhoneLayout />}>
      <Route errorElement={<CrashedPage />}>
        <Route index element={<PocketTodayPage />} />
        <Route path="/progress" element={<ProgressPage />} />
        <Route path="/topics" element={<TopicsPage />} />
        <Route path="/topic/:id" element={<TopicPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/more" element={<MorePage />} />
        <Route path="*" element={<OnYourMacPage />} />
      </Route>
    </Route>
  </>
)

const MAC_ROUTES = (
  <>
    <Route path="/session/:id" element={<SessionPage />} />
    <Route element={<Layout />}>
      <Route errorElement={<CrashedPage />}>
        <Route index element={<TodayPage />} />
        <Route path="/welcome" element={<WelcomePage />} />
        <Route path="/map" element={<MapPage />} />
        <Route path="/topic/:id" element={<TopicPage />} />
        <Route path="/practice" element={<Moved to="/practice/library" />} />
        <Route path="/practice/:tab" element={<PracticePage />} />
        <Route path="/progress" element={<ProgressHub />} />
        <Route path="/progress/:tab" element={<ProgressHub />} />
        {/* Old addresses, kept working: the pages moved into Practice and Progress. */}
        <Route path="/library" element={<Moved to="/practice/library" />} />
        <Route path="/projects" element={<Moved to="/practice/projects" />} />
        <Route path="/stats" element={<Moved to="/progress/memory" />} />
        <Route path="/plan" element={<Moved to="/plan/rhythm" />} />
        <Route path="/plan/:section" element={<PlanPage />} />
        <Route path="/study" element={<StudyPage />} />
        <Route path="/settings" element={<Moved to="/settings/claude" />} />
        <Route path="/settings/:section" element={<SettingsPage />} />
        <Route path="/subjects/new" element={<SubjectWizardPage />} />
        <Route path="/guide" element={<GuidePage />} />
        <Route path="/subjects/drafts/:slug" element={<SubjectWizardPage />} />
        <Route path="/interviews" element={<NeedsFeature feature="interviews"><InterviewsPage /></NeedsFeature>} />
        <Route path="/interviews/practice" element={<NeedsFeature feature="interviews"><InterviewsPage tab="practice" /></NeedsFeature>} />
        <Route path="/interviews/cv" element={<NeedsFeature feature="interviews"><InterviewsPage tab="cv" /></NeedsFeature>} />
        <Route path="/interviews/:id" element={<NeedsFeature feature="interviews"><ApplicationPage /></NeedsFeature>} />
        <Route path="/codebases" element={<Moved to="/practice/codebases" />} />
        <Route path="/codebases/:slug" element={<NeedsFeature feature="codebases"><CodebasePage /></NeedsFeature>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Route>
  </>
)

/** A page that throws shows the crash page inside its layout (the top frame and rail stay); a throw in
 * a layout or a session takes the whole window. Nothing ever leaves a blank screen. */
const ROUTES = <Route errorElement={<CrashedPage full />}>{CLOUD ? PHONE_ROUTES : MAC_ROUTES}</Route>

// A data router: every navigation goes through its one `navigate`. Each page's data is fetched before
// the page changes (and when you point at a link to it), so pages come in with their content rather
// than a skeleton.
const router = freshAfterUpdate(openWhenReady(createBrowserRouter(createRoutesFromElements(ROUTES)), prefetchPage), queryClient)
prefetchOnIntent()
window.addEventListener('keydown', heldEnter, true)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <IslandHost />
    </QueryClientProvider>
  </StrictMode>,
)
