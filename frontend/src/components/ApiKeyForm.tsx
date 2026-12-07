import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api'
import { Button, ErrorBox } from './ui'

const CONSOLE = 'https://platform.claude.com'

/** How to get a key, for someone who has never made one. */
export function ApiKeySteps() {
  const link = (path: string, text: string) => (
    <a className="text-accent underline" href={`${CONSOLE}${path}`} target="_blank" rel="noreferrer">
      {text}
    </a>
  )
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm">
      <li>
        Open the {link('/settings/keys', 'Claude Console')} and sign in, or create an account. It's separate from a
        Claude.ai subscription.
      </li>
      <li>
        In {link('/settings/billing', 'Billing')}, add some credit (start small: Settings here shows what you
        spend) and set a monthly limit, so it can never spend more than you choose.
      </li>
      <li>
        In {link('/settings/keys', 'API keys')}, create a key (call it "Personal Tutor") and copy it. It starts with{' '}
        <code>sk-ant-</code>.
      </li>
      <li>Paste it below and press Save key. It's kept on this computer only.</li>
    </ol>
  )
}

/** Paste your Anthropic API key: the server checks it with Anthropic and saves it to .env. */
export function ApiKeyForm({ onSaved }: { onSaved?: () => void }) {
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ api_key: boolean; checked: boolean }>('/settings/api-key', { key }),
    onSuccess: () => {
      setKey('')
      qc.invalidateQueries({ queryKey: ['status'] })
      qc.invalidateQueries({ queryKey: ['today'] })
      onSaved?.()
    },
  })
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (key.trim()) save.mutate()
      }}
    >
      <label htmlFor="api-key" className="block text-sm font-medium">
        Your API key
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="api-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="sk-ant-…"
          className="field min-w-0 flex-1 px-3 py-2 font-mono text-sm"
        />
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!key.trim()}>
          Save key
        </Button>
      </div>
      {save.data && !save.data.checked && (
        <p className="text-sm text-warn">
          Saved, but Anthropic couldn't be reached to check it. If questions don't appear, check your internet
          connection.
        </p>
      )}
      {save.error && <ErrorBox error={save.error} />}
    </form>
  )
}
