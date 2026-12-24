import { hasControlByte } from '../../../shell/launch/startup-command-submission'
import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'

export const TRAE_MODEL_LIST_ARGS = ['models', '--json']

export function parseTraeModelList(stdout: string): CommitMessageModel[] {
  let rows: unknown
  try {
    rows = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) {
    return []
  }

  const byId = new Map<string, CommitMessageModel>()
  for (const row of rows) {
    const value: unknown = row
    if (!value || typeof value !== 'object') {
      continue
    }
    const name = 'name' in value && typeof value.name === 'string' ? value.name.trim() : ''
    // --model expects the configured selector, which can differ from real_name and backend_model.
    const configName =
      'config_name' in value && typeof value.config_name === 'string'
        ? value.config_name.trim()
        : ''
    const id = configName || name
    if (!id || id.startsWith('-') || hasControlByte(id) || byId.has(id)) {
      continue
    }
    const description =
      'description' in value && typeof value.description === 'string'
        ? value.description.trim()
        : ''
    const contextWindow = 'context_window' in value ? value.context_window : undefined
    const hasWindow =
      typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0
    byId.set(id, {
      id,
      label: name || id,
      ...(description ? { description } : {}),
      ...(hasWindow ? { contextWindowTokens: contextWindow } : {})
    })
  }
  return [...byId.values()]
}
