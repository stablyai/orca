import { labelFromModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import { assertJsonTextStructureWithinLimits } from '../../../json-stream/json-text-structure-limit'
import { isPlainRecord } from '../../../validation/plain-record'
import type { CommitMessageModel, ThinkingLevel } from './commit-message-agent-spec'

const labels = new Map([
  ['t', 'On'],
  ['none', 'Off'],
  ['xhigh', 'Extra High']
])

// selectable includes both effort levels and the boolean thinking variants (t)/(none).
function variants(name: string, selectable: unknown): ThinkingLevel[] {
  const levels = new Map<string, ThinkingLevel>()
  if (Array.isArray(selectable)) {
    for (const value of selectable) {
      if (typeof value !== 'string' || !value.startsWith(name)) {
        continue
      }
      const id = /^\(([a-z]{1,32})\)$/.exec(value.slice(name.length))?.[1]
      if (id) {
        levels.set(id, { id, label: labels.get(id) ?? labelFromModelId(id) })
      }
    }
  }
  return [...levels.values()]
}

export function parsePolytokenModelList(stdout: string): CommitMessageModel[] {
  if (stdout.length > 4 * 1024 * 1024) {
    return []
  }
  let root: unknown
  try {
    assertJsonTextStructureWithinLimits(stdout, { structuralTokens: 200_000, nestingDepth: 16 })
    root = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!isPlainRecord(root) || !Array.isArray(root.models)) {
    return []
  }
  const models = new Map<string, CommitMessageModel>()
  for (const row of root.models) {
    if (!isPlainRecord(row) || typeof row.name !== 'string') {
      continue
    }
    const id = row.name.trim()
    if (!id || id === 'default' || id.startsWith('-') || models.has(id)) {
      continue
    }
    const thinkingLevels = variants(id, row.selectable)
    const preferred = isPlainRecord(row.reasoning) ? row.reasoning.default_level : undefined
    models.set(id, {
      id,
      label: id
        .split('/')
        .map((part) => labelFromModelId(part))
        .join(' '),
      ...(root.default_model === id || row.is_default === true ? { isDefault: true } : {}),
      ...(thinkingLevels.length ? { thinkingLevels } : {}),
      ...(typeof preferred === 'string' && thinkingLevels.some((level) => level.id === preferred)
        ? { defaultThinkingLevel: preferred }
        : {})
    })
    if (models.size === 500) {
      break
    }
  }
  return [...models.values()]
}
