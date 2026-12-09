import { createContext, useContext } from 'react'

/** True when rendered inside a `TurnProcessGroup` timeline rail so child parts
 *  (ReasoningText, MarkdownText narration, superseded PlanCard) adopt flat timeline chrome. */
export const ProcessTimelineContext = createContext<boolean>(false)

export function useInsideProcessTimeline(): boolean {
  return useContext(ProcessTimelineContext)
}
