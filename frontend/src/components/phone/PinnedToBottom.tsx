import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { StepPaused } from '../session/paused'

/** On the phone, bars pinned to the bottom of the screen are drawn at the top of the page (a
 * portal): inside an animated step they'd be pinned to the step instead (a transform makes its
 * own frame for position: fixed). Outside the step, hiding it doesn't hide them: they go while
 * you look back at an earlier step. */
export function PinnedToBottom({ children }: { children: ReactNode }) {
  const paused = useContext(StepPaused)
  return paused ? null : createPortal(children, document.body)
}
