import { createContext } from 'react'

/** True while you look back at an earlier step: the step you're on stays mounted (so a half-written
 * answer survives) but hidden, and its keys and answer timer stand still. */
export const StepPaused = createContext(false)
