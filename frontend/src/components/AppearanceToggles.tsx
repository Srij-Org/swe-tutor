import { useState } from 'react'
import { calmSaved, setCalm } from '../calm'
import { setSound, soundOn } from '../sound'
import { lightSaved, setLight } from '../theme'
import { Toggle } from './ui'

/** How the app looks, in this browser: applies at once (not part of Save settings). */
export function AppearanceToggles() {
  const [calm, setCalmState] = useState(calmSaved)
  const [light, setLightState] = useState(lightSaved)
  const [sound, setSoundState] = useState(soundOn)
  return (
    <>
      <Toggle
        checked={light}
        onChange={(v) => {
          setLight(v)
          setLightState(v)
        }}
        label="Light theme"
        description="Personal Tutor is dark unless this is on. Takes effect straight away, in this browser."
      />
      <Toggle
        checked={calm}
        onChange={(v) => {
          setCalm(v)
          setCalmState(v)
        }}
        label="Fewer animations"
        description="No moving embers, pages rising in, rolling numbers, pops or celebrations: everything appears at once. Takes effect straight away, in this browser."
      />
      <Toggle
        checked={sound}
        onChange={(v) => {
          setSound(v)
          setSoundState(v)
        }}
        label="Sound"
        description="A quiet ember crackle while Today is open. Starts with your first click or key press, in this browser."
      />
    </>
  )
}
