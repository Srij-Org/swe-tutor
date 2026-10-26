import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/jetbrains-mono'
import { BrowserRouter, Route, Routes } from 'react-router'
import { Layout } from './components/Layout'
import { calmSaved, setCalm } from './calm'
import { lightSaved, setLight } from './theme'
import './index.css'
import { LibraryPage } from './pages/Library'
import { MapPage } from './pages/MapPage'
import { NotFoundPage } from './pages/NotFound'
import { ProjectsPage } from './pages/Projects'
import { SessionPage } from './pages/Session'
import { SettingsPage } from './pages/Settings'
import { StatsPage } from './pages/Stats'
import { ProgressPage } from './pages/Progress'
import { TodayPage } from './pages/Today'
import { TopicPage } from './pages/TopicPage'
import { WelcomePage } from './pages/Welcome'
import { CLOUD } from './mode'
import { PhoneLayout } from './components/phone/PhoneLayout'
import { LoginPage } from './pages/phone/Login'
import { MorePage } from './pages/phone/More'
import { OnYourMacPage } from './pages/phone/OnYourMac'
import { PocketTodayPage } from './pages/phone/PocketToday'
import { TopicsPage } from './pages/phone/Topics'

if (calmSaved()) setCalm(true)
if (lightSaved()) setLight(true)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {CLOUD ? <PhoneRoutes /> : <MacRoutes />}
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)

/** The phone's deployment: reviews, and reading how you're doing. */
function PhoneRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/session/:id" element={<SessionPage />} />
      <Route element={<PhoneLayout />}>
        <Route index element={<PocketTodayPage />} />
        <Route path="/progress" element={<ProgressPage />} />
        <Route path="/topics" element={<TopicsPage />} />
        <Route path="/topic/:id" element={<TopicPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/more" element={<MorePage />} />
        <Route path="*" element={<OnYourMacPage />} />
      </Route>
    </Routes>
  )
}

function MacRoutes() {
  return (
    <Routes>
      <Route path="/session/:id" element={<SessionPage />} />
      <Route element={<Layout />}>
        <Route index element={<TodayPage />} />
        <Route path="/welcome" element={<WelcomePage />} />
        <Route path="/map" element={<MapPage />} />
        <Route path="/topic/:id" element={<TopicPage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/progress" element={<ProgressPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}
