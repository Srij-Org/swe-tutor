import { useQueryClient } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, ApiError } from '../../api'
import { Button } from '../../components/ui'

/** Sign in to the phone's deployment. A plain username + password form, so iCloud Keychain offers
 * to save it and Face ID fills it next time; the cookie then lasts a year on this phone. */
export function LoginPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [username, setUsername] = useState('me')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const next = params.get('next')?.startsWith('/') ? params.get('next')! : '/'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.post('/login', { username, password })
      qc.clear()
      navigate(next === '/login' ? '/' : next, { replace: true })
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? 'Too many wrong passwords. Try again in a quarter of an hour.'
          : err instanceof ApiError && err.status === 401
            ? "That isn't the right password."
            : err instanceof Error
              ? err.message
              : String(err),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page-backdrop pt-safe pb-safe flex min-h-dvh items-center justify-center px-4">
      <form onSubmit={submit} method="post" className="w-full max-w-sm space-y-5 rounded-2xl border border-border bg-surface p-6 shadow-card">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent-soft text-accent">
            <Lock className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">SWE Tutor</h1>
            <p className="text-sm text-muted">Sign in to review on your phone.</p>
          </div>
        </div>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Username</span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="h-12 w-full rounded-lg border border-border bg-bg px-3 text-base outline-none focus:border-accent"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Password</span>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="h-12 w-full rounded-lg border border-border bg-bg px-3 text-base outline-none focus:border-accent"
          />
        </label>
        {error && (
          <p role="alert" className="rounded-lg bg-bad-soft p-3 text-sm text-bad">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!password} className="w-full">
          Sign in
        </Button>
      </form>
    </div>
  )
}
