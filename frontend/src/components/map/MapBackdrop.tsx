import { lazy, Suspense, useState } from 'react'
import { liveMotion, token, useIdle } from '../Ambience'

const MapShader = lazy(() => import('./MapShader'))

/** Behind the knowledge map: a field of dots that bends away from the cursor, so the map reads as a
 * space you move through. A still dot grid where the GPU one can't run (or motion is off). */
export function MapBackdrop() {
  const [live] = useState(liveMotion)
  const idle = useIdle(800)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const [colours] = useState(() => ({ bg: token('--bg'), dot: token('--hue-teal'), glow: token('--hue-sky') }))
  const shader = live && idle && !failed
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div className={'map-dots absolute inset-0 transition-opacity duration-700 ' + (shader && ready ? 'opacity-0' : '')} />
      {shader && (
        <Suspense fallback={null}>
          <MapShader
            {...colours}
            onReady={() => setReady(true)}
            onUnavailable={() => setFailed(true)}
            className={'transition-opacity duration-700 ' + (ready ? 'opacity-100' : 'opacity-0')}
          />
        </Suspense>
      )}
    </div>
  )
}
