import clsx from 'clsx'
import { DotGrid, GridDistortion, RadialGradient, Shader } from 'shaders/react'
import { mix } from '../AmbientShader'

/** The map's backdrop on the GPU: a teal glow, a grid of faintly twinkling dots, and the grid bent
 * around the cursor (it springs back as you move on). */
export default function MapShader({
  bg,
  dot,
  glow,
  className,
  onReady,
  onUnavailable,
}: {
  bg: string
  dot: string
  glow: string
  className?: string
  onReady: () => void
  onUnavailable: () => void
}) {
  return (
    <div className={clsx('absolute inset-0', className)}>
      <Shader className="h-full w-full" disableTelemetry onReady={onReady} onUnavailable={onUnavailable}>
        <RadialGradient colorA={mix(bg, glow, 0.14)} colorB={bg} center={{ x: 0.5, y: 0.4 }} radius={0.9} colorSpace="oklab" />
        <DotGrid color={mix(bg, dot, 0.5)} density={46} dotSize={0.16} twinkle={0.25} speed={0.2} blendMode="screen" />
        <GridDistortion intensity={1.4} radius={0.7} decay={3.5} gridSize={36} />
      </Shader>
    </div>
  )
}
