import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, ApiError } from '../../api'
import { Ambience } from '../../components/Ambience'
import { Button, Logo } from '../../components/ui'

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
      <Ambience tone="indigo" live={false} />
      <form onSubmit={submit} method="post" className="w-full max-w-sm animate-pop space-y-5 surface rounded-3xl border border-border p-6 shadow-lift">
        <div className="flex items-center gap-3">
          <Logo size={48} />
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
