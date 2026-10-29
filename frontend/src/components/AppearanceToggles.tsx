import { useEffect, useState } from 'react'
import { calmSaved, setCalm } from '../calm'
import { darkroomMode, isDarkroom, lightSaved, NIGHT_FROM, NIGHT_TO, setDarkroomMode, setLight, type DarkroomMode } from '../theme'
import { Segmented, Toggle } from './ui'

const hour = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`

/** How the app looks, in this browser: applies at once (not part of Save settings). */
export function AppearanceToggles() {
  const [calm, setCalmState] = useState(calmSaved)
  const [light, setLightState] = useState(lightSaved)
  const [darkroom, setDarkroom] = useState(darkroomMode)
  const [on, setOn] = useState(isDarkroom)
  useEffect(() => {
    const again = () => setOn(isDarkroom())
    window.addEventListener('tutor:theme', again)
    return () => window.removeEventListener('tutor:theme', again)
  }, [])
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg p-2 text-sm">
        <span>
          <span className="font-medium">Darkroom</span>
          <span className="block max-w-md text-xs text-muted">
            Everything goes red on black, with no blue light at all (blue light is what keeps you awake most). Automatic:
            from {hour(NIGHT_FROM)} to {hour(NIGHT_TO)}. {on ? 'On now.' : 'Off now.'}
          </span>
        </span>
        <Segmented<DarkroomMode>
          label="Darkroom"
          size="sm"
          value={darkroom}
          onChange={(m) => {
            setDarkroomMode(m)
            setDarkroom(m)
            setOn(isDarkroom())
          }}
          options={[
            { value: 'auto', label: 'Automatic' },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
        />
      </div>
      <Toggle
        checked={light}
        onChange={(v) => {
          setLight(v)
          setLightState(v)
        }}
        label="Light theme"
        description="SWE Tutor is dark (Ember) unless this is on; Darkroom always shows it dark. Takes effect straight away, in this browser."
      />
      <Toggle
        checked={calm}
        onChange={(v) => {
          setCalm(v)
          setCalmState(v)
        }}
        label="Fewer animations"
        description="No moving embers, page morphs, rolling numbers, pops or celebrations: everything appears at once. Takes effect straight away, in this browser."
      />
    </>
  )
}
