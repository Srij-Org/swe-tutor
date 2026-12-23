// Long jobs you can leave running (engine/jobs.py): the page that starts one says what it's doing, the header keeps count
// wherever you go, and a message says when one's done and takes you to it. Nothing interrupts a session.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type JobKind } from './api'
import { IslandHost } from './components/Island'
import { JobNote } from './components/JobNote'
import { JobsMenu } from './components/JobsMenu'
import { Button } from './components/ui'
import { JOB_KINDS, useJob } from './jobs'
import { currentSubject, setCurrentSubject } from './subjectStore'
import { expectAccessible } from './test/axe'
import { fakeJobs, lookAgain } from './test/fakeJobs'
import { fakeServer } from './test/fakeServer'
import { noteWait } from './waits'

let jobs: ReturnType<typeof fakeJobs>
let server: ReturnType<typeof fakeServer>

const SUBJECTS = {
  subjects: [
    { id: 'swe', name: 'Software engineering', active: true, accent: 'orange', due: 0 },
    { id: 'psy', name: 'Psychology', active: true, accent: 'blue', due: 0 },
  ],
}

beforeEach(() => {
  setCurrentSubject('swe')
  jobs = fakeJobs()
  server = fakeServer([
    [/\/jobs/, (_body, url) => jobs.reply(url)],
    [/\/propose$/, () => jobs.begin('project_ideas', currentSubject()!)],
    [/\/subjects$/, () => SUBJECTS],
  ])
})

/** A page that starts a job and shows what it gives. */
function Ideas() {
  const ideas = useJob<{ projects: number }>('project_ideas')
  const list = useQuery({ queryKey: ['projects'], queryFn: () => api.get('/projects') })
  return (
    <>
      <Button loading={ideas.running} onClick={() => ideas.start('/propose')}>Propose projects</Button>
      <JobNote of={ideas} />
      {ideas.result && <p>{ideas.result.projects} ideas</p>}
      <p>{list.isSuccess && 'The list'}</p>
    </>
  )
}
function Where() {
  const { pathname, hash } = useLocation()
  return <p data-testid="where">{pathname + hash}</p>
}

function show(at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }) // (as the app's)
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          {/* A session has the window to itself. */}
          <Route path="/session/:id" element={<Link to="/map">Leave the session</Link>} />
          <Route element={<><JobsMenu /><Outlet /></>}>
            <Route path="/practice/projects" element={<><Ideas /><Link to="/session/1">Study</Link><Link to="/map">The Map</Link></>} />
            <Route path="*" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
      <IslandHost />
    </QueryClientProvider>,
  )
}
const header = () => screen.queryByRole('button', { name: /^In the background/ })
const message = () => document.querySelector('.island')?.textContent
const opened = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^In the background/ }))
  return within(screen.getByRole('menu', { name: 'In the background' })).getAllByRole('menuitem')
}

describe('the page that starts one', () => {
  it("says what it's doing, how long that usually takes, and that you can leave", async () => {
    show('/practice/projects')
    const press = await screen.findByRole('button', { name: 'Propose projects' })
    expect(header()).toBeNull()
    fireEvent.click(press)
    const says = await screen.findByText(/^Designing projects/)
    expect(says.textContent).toMatch(/usually about a minute\. You can leave this page: it carries on\./)
    expect(says.closest('p')!.textContent).toMatch(/0:0\d so far$/)
    expect((press as HTMLButtonElement).disabled).toBe(true)
    expect(header()!.textContent).toBe('1 running')
    await expectAccessible()
  })

  it("shows what it gives and asks its lists again, with nothing announced: you're looking at it", async () => {
    show('/practice/projects')
    fireEvent.click(await screen.findByRole('button', { name: 'Propose projects' }))
    await screen.findByText(/^Designing projects/)
    const asked = server.sent(/\/projects$/).length
    jobs.end('project_ideas', { result: { projects: 3 } })
    await lookAgain()
    expect(await screen.findByText('3 ideas')).toBeTruthy()
    await waitFor(() => expect(server.sent(/\/projects$/).length).toBe(asked + 1))
    await waitFor(() => expect(jobs.all[0].seen).toBe(true))
    expect(header()).toBeNull()
    expect(message()).toBeUndefined()
  })

  it('says why one failed, with the way to put it right, until you leave', async () => {
    show('/practice/projects')
    fireEvent.click(await screen.findByRole('button', { name: 'Propose projects' }))
    await screen.findByText(/^Designing projects/)
    jobs.end('project_ideas', { state: 'failed', error: 'Monthly budget reached.', code: 'budget' })
    await lookAgain()
    expect((await screen.findByRole('alert')).textContent).toContain('Monthly budget reached.')
    expect(screen.getByRole('link', { name: 'Change your budget in Settings' }).getAttribute('href')).toBe('/settings/spending')
    cleanup()
    show('/practice/projects')
    await screen.findByText('The list')
    await lookAgain()
    expect(screen.queryByRole('alert')).toBeNull() // you've been told
  })

  it('says when the app was closed on one, which can then be started again', async () => {
    jobs.begin('project_ideas', 'swe', { state: 'stopped', error: 'Personal Tutor was closed before this finished. Start it again.' })
    show('/practice/projects')
    expect(await screen.findByText(/closed before this finished/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Propose projects' }))
    expect(await screen.findByText(/^Designing projects/)).toBeTruthy()
    expect(screen.queryByText(/closed before this finished/)).toBeNull()
  })

  it('shows one begun before you left and came back', async () => {
    jobs.begin('project_ideas', 'swe', { started: new Date(Date.now() - 65_000).toISOString() })
    show('/practice/projects')
    expect((await screen.findByText(/^Designing projects/)).closest('p')!.textContent).toMatch(/1:0\d so far$/)
    expect((screen.getByRole('button', { name: 'Propose projects' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('wherever you are', () => {
  it('the header lists what is running and what is ready, by name', async () => {
    jobs.begin('milestone_review', 7, { title: 'Search and delete', started: new Date(Date.now() - 42_000).toISOString() })
    jobs.begin('lesson_build', 3, { title: 'Arranging tests' })
    jobs.end('lesson_build', { result: { topic_id: 'tool-tests' } })
    show('/map')
    await waitFor(() => expect(header()!.textContent).toBe('1 ready · 1 running'))
    const [lesson, review] = await opened()
    expect(lesson.textContent).toContain('Your lesson is ready: Arranging tests')
    expect(review.textContent).toMatch(/Search and delete.*0:4\d so far, usually about/)
    await expectAccessible()
    expect(document.activeElement).toBe(lesson)
    fireEvent.keyDown(lesson, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(review)
    fireEvent.click(lesson)
    expect((await screen.findByTestId('where')).textContent).toBe('/plan/research#lesson-3')
    await waitFor(() => expect(header()!.textContent).toBe('1 running')) // seen
  })

  it('a message says when one is done, and takes you to it, in the subject it was started in', async () => {
    jobs.begin('project_ideas', 'psy', { subject: 'psy' })
    show('/map')
    await waitFor(() => expect(header()).toBeTruthy())
    expect((await opened())[0].textContent).toContain('Psychology')
    jobs.end('project_ideas', { result: { projects: 3 } })
    await lookAgain()
    fireEvent.click(await screen.findByRole('button', { name: 'Your project ideas are ready' }))
    await waitFor(() => expect(screen.queryByTestId('where')).toBeNull()) // on the Projects page
    expect(currentSubject()).toBe('psy')
    await waitFor(() => expect(jobs.all[0].seen).toBe(true))
  })

  it("opened from the header, its page says why it didn't finish, until you leave", async () => {
    jobs.begin('project_ideas', 'swe')
    jobs.end('project_ideas', { state: 'failed', error: 'Claude is busy. Try again.', code: 'llm' })
    show('/map')
    await waitFor(() => expect(header()!.textContent).toBe("1 didn't finish"))
    fireEvent.click((await opened())[0])
    expect((await screen.findByRole('alert')).textContent).toContain('Claude is busy. Try again.')
    await waitFor(() => expect(jobs.all[0].seen).toBe(true))
    expect(header()).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'The Map' }))
    await screen.findByTestId('where')
    cleanup()
    show('/practice/projects')
    await screen.findByText('The list')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('and when one failed, in its own words', async () => {
    jobs.begin('interview_research', 2, { title: 'Acme' })
    show('/map')
    await waitFor(() => expect(header()).toBeTruthy())
    jobs.end('interview_research', { state: 'failed', error: 'Claude is busy. Try again.', code: 'llm' })
    await lookAgain()
    await waitFor(() => expect(message()).toBe('Interview research, Acme: Claude is busy. Try again.'))
    expect(header()!.textContent).toBe("1 didn't finish")
    expect(JOB_KINDS.interview_research.to(jobs.all[0])).toBe('/interviews/2#research') // where it says why
    expect(JOB_KINDS.interview_research.to({ ...jobs.all[0], state: 'done' })).toBe('/interviews/2') // it's the whole profile
  })

  it('says nothing in a session: that waits until you leave it', async () => {
    show('/practice/projects')
    fireEvent.click(await screen.findByRole('button', { name: 'Propose projects' }))
    await screen.findByText(/^Designing projects/)
    fireEvent.click(screen.getByRole('link', { name: 'Study' }))
    jobs.end('project_ideas', { result: { projects: 3 } })
    await lookAgain()
    expect(message()).toBeUndefined()
    fireEvent.click(await screen.findByRole('link', { name: 'Leave the session' }))
    await waitFor(() => expect(message()).toBe('Your project ideas are ready'))
  })

  it('one that ended before the app was opened is in the header, not announced', async () => {
    jobs.begin('project_ideas', 'swe')
    jobs.end('project_ideas')
    show('/map')
    await waitFor(() => expect(header()!.textContent).toBe('1 ready'))
    expect(message()).toBeUndefined()
  })

  it('says how long yours usually take, once there have been a few', async () => {
    for (const took of [200, 190, 210]) noteWait('job:curriculum_research', took * 1000)
    jobs.begin('curriculum_research', 'swe')
    show('/map')
    expect((await opened())[0].textContent).toMatch(/usually about 3 minutes/)
  })

  it('times each one that works', async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
    for (const n of [4, 4, 4]) {
      jobs.begin('milestone_review', 7, { started: minutesAgo(n) })
      show('/map')
      await waitFor(() => expect(header()!.textContent).toBe('1 running'))
      jobs.end('milestone_review')
      await lookAgain()
      await waitFor(() => expect(header()!.textContent).toBe('1 ready'))
      cleanup()
    }
    jobs.begin('milestone_review', 7)
    show('/map')
    expect((await opened())[0].textContent).toMatch(/usually about 4 minutes/)
  })

  it('leaves out a kind this window is too old to know', async () => {
    jobs.begin('made_up_later' as JobKind, 'swe')
    jobs.begin('project_ideas', 'swe')
    show('/map')
    await waitFor(() => expect(header()!.textContent).toBe('1 running'))
  })
})

it('keeps the one you just started when an older answer comes in after it', async () => {
  let reply = () => {}
  const held = new Promise<void>((resolve) => (reply = resolve))
  let first = true
  server.routes.unshift([/\/jobs$/, async (_body, url) => {
    if (!first) return jobs.reply(url)
    first = false
    await held
    return [] // as it was before you pressed
  }])
  show('/practice/projects')
  fireEvent.click(await screen.findByRole('button', { name: 'Propose projects' }))
  await screen.findByText(/^Designing projects/)
  await act(async () => reply())
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.getByText(/^Designing projects/)).toBeTruthy()
  expect(vi.mocked(fetch)).toHaveBeenCalled()
})
