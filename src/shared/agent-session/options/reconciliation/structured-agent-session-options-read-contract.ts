import type { AgentSessionOptionCatalog } from '../catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'
import type { StructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'

export type ReadContext = {
  owner: readonly unknown[]
  reset: readonly unknown[]
  sessionId: string | null
  fence: number | null
  seed: () => StructuredAgentSessionOptionState
  controller: StructuredSessionSelectionController
  eligible: boolean
  optionCatalog: AgentSessionOptionCatalog | null
  newLaunch: boolean
  coherentCatalog: boolean
  authority: () => unknown
  isCurrent: () => boolean
  request: () => Promise<AgentSessionOptionsResult>
  accepted?: () => void
}

export type ReadSnapshot = {
  optionState: StructuredAgentSessionOptionState
  support: {
    result: AgentSessionOptionsResult
    owner: readonly unknown[]
    sessionId: string | null
    fence: number | null
  } | null
}
