import type { AgentSessionModelOption } from './agent-session-model-option'
import { acceptedModelEfforts } from './structured-agent-session-discovered-model'

/** Unknown metadata admits a scalar; an explicit empty menu admits none. */
export function agentSessionEffortLevels(
  model: AgentSessionModelOption | undefined
): ReadonlySet<string> | null {
  return !model || model.effortsKnown === false
    ? null
    : new Set(acceptedModelEfforts(model).map((choice) => choice.value))
}
