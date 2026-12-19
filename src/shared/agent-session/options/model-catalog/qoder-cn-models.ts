import type { AgentSessionModelOption } from './agent-session-model-option'

type Model = Pick<AgentSessionModelOption, 'id' | 'label' | 'resolvedModel'>

// Qoder CN lists built-ins by name in --list-models and by key in chats.
function byName<T extends Model>(models: readonly T[]): Map<string, T | null> {
  const names = new Map<string, T | null>()
  for (const model of models) {
    const name = model.label.replace(/ \(default\)$/, '')
    names.set(name, names.has(name) ? null : model)
  }
  return names
}

export function resolveQoderCnModelId(
  agent: string,
  models: readonly Model[],
  id: string | null
): string | null {
  if (agent !== 'qoder-cn' || !id || models.some((row) => row.id === id)) {
    return id
  }
  return models.find((row) => row.resolvedModel === id)?.id ?? byName(models).get(id)?.id ?? id
}

export function qoderCnModelPairs<T extends Model, U extends Model>(
  probe: readonly T[],
  chat: readonly U[]
): [T, U][] {
  const indexed = byName(chat)
  const chatIds = new Set(chat.map((row) => row.id))
  const probeIds = new Set(probe.map((row) => row.id))
  const pairs: [T, U][] = []
  for (const row of byName(probe).values()) {
    if (!row?.id || row.id !== row.label || chatIds.has(row.id)) {
      continue
    }
    const match = indexed.get(row.id)
    if (match?.id && !probeIds.has(match.id)) {
      pairs.push([row, match])
    }
  }
  return pairs
}
