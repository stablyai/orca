/** Model ids the person hid from pickers, keyed by agent id. Searching still reaches hidden models. */
export type HiddenAgentModelsSettings = {
  hiddenModelIdsByAgent?: Record<string, string[]>
}

const NO_HIDDEN_MODELS: ReadonlySet<string> = new Set()

export function hiddenModelIdsForAgent(
  byAgent: HiddenAgentModelsSettings['hiddenModelIdsByAgent'],
  agent: string | undefined
): ReadonlySet<string> {
  const ids = agent && byAgent ? byAgent[agent] : undefined
  return Array.isArray(ids) ? new Set(ids) : NO_HIDDEN_MODELS
}

/** Returns the next map with `modelId` hidden or shown for `agent`; drops empty agent keys. */
export function withAgentModelHidden(
  byAgent: Record<string, string[]> | undefined,
  agent: string,
  modelId: string,
  hidden: boolean
): Record<string, string[]> {
  const current = byAgent?.[agent] ?? []
  const next = hidden
    ? current.includes(modelId)
      ? current
      : [...current, modelId]
    : current.filter((id) => id !== modelId)
  const result = { ...byAgent }
  if (next.length === 0) {
    delete result[agent]
  } else {
    result[agent] = next
  }
  return result
}
