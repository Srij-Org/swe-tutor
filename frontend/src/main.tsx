import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import { BrowserRouter, Route, Routes } from 'react-router'
import { Layout } from './components/Layout'
import { calmSaved, setCalm } from './calm'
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

if (calmSaved()) setCalm(true)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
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
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
