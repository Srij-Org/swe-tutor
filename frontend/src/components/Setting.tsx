// Things you set that save themselves (settings.ts), and what they say beside them.
import clsx from 'clsx'
import type { ComponentProps, ReactNode } from 'react'
import { errorText } from '../api'
import { useSettings, type Setting } from '../settings'
import { ErrorBox, Loading, NumberField, Toggle, useAfter } from './ui'

type Sent = Pick<Setting<unknown>, 'state' | 'at' | 'error'>

/** "Saved", for a few seconds after a change has been. */
export function SavedNote({ of: s, className }: { of: Sent; className?: string }) {
  return (
    <span role="status" className={clsx('text-xs text-good', className)}>
      {s.state === 'saving' && <Saving />}
      {s.state === 'saved' && <span key={s.at} className="animate-saved">Saved</span>}
    </span>
  )
}

/** Only once it's slow: most are saved before you'd read it. */
function Saving() {
  return useAfter(400) && <span className="text-muted">Saving…</span>
}

/** Why a change wasn't saved (what's shown is what the app still has). */
export function SaveError({ of: s, className }: { of: Sent; className?: string }) {
  if (s.error == null) return null
  return <p role="alert" className={clsx('text-sm text-bad', className)}>{errorText(s.error)}</p>
}

export function SettingToggle({ of: s, label, description }: { of: Setting<boolean>; label: string; description: ReactNode }) {
  return (
    <div className="relative">
      <Toggle checked={s.value} onChange={s.set} label={label} description={description} />
      {/* Under the switch, where nothing has to move for it. */}
      <SavedNote of={s} className="pointer-events-none absolute top-8 left-2 w-9 text-center" />
      <SaveError of={s} className="px-2" />
    </div>
  )
}

/** `whole`: only whole numbers. */
export function SettingNumber({ of: s, whole, ...field }: { of: Setting<number>; whole?: boolean } & Omit<ComponentProps<typeof NumberField>, 'value' | 'onChange' | 'onUnfinished'>) {
  return (
    <span onBlur={s.settle} onKeyDown={(e) => e.key === 'Enter' && s.settle()}>
      <NumberField {...field} value={s.value} onChange={(n) => s.set(whole ? Math.round(n) : n)} onUnfinished={s.pause} />
    </span>
  )
}

/** The parts of a page that show settings, once they've loaded. */
export function WithSettings({ children }: { children: ReactNode }) {
  const settings = useSettings()
  if (settings.data) return children
  return settings.error ? <ErrorBox error={settings.error} onRetry={() => settings.refetch()} /> : <Loading shape="section" />
}
