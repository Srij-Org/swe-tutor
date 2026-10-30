import { useState } from 'react'
import { calmSaved, setCalm } from '../calm'
import { lightSaved, setLight } from '../theme'
import { Toggle } from './ui'

/** How the app looks, in this browser: applies at once (not part of Save settings). */
export function AppearanceToggles() {
  const [calm, setCalmState] = useState(calmSaved)
  const [light, setLightState] = useState(lightSaved)
  return (
    <>
      <Toggle
        checked={light}
        onChange={(v) => {
          setLight(v)
          setLightState(v)
        }}
        label="Light theme"
        description="SWE Tutor is dark unless this is on. Takes effect straight away, in this browser."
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
