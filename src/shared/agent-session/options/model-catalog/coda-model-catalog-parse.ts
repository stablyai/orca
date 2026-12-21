import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import { labelFromModelId } from './model-id-label'

/**
 * Coda has no `models` subcommand; its model catalog lives on disk at
 * `~/.coda/catalog/<hash>.json`, refreshed by the CLI's own setup/providers flow.
 * This module is the pure parse half of the catalog reader: no node:fs imports, so
 * renderer bundles that reach it through the coda option catalog stay sandbox-safe.
 */

/** Coda's default model id, matching the `model` key in ~/.coda/config.json. */
export const CODA_DEFAULT_MODEL_ID = 'globant_dgx/GLM-5.3-Flash'

type CodaCatalogModel = {
  id?: unknown
  name?: unknown
  fullName?: unknown
  contextWindow?: unknown
  maxOutputTokens?: unknown
  description?: unknown
  type?: unknown
}

type CodaCatalogFile = {
  providersWithModels?: unknown
  fetchedAt?: unknown
}

/** Model kinds Coda lists for completeness but that cannot run a chat turn. */
const NON_CHAT_MODEL_TYPES = new Set(['embedding', 'rerank', 'image', 'audio', 'moderation'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A model row that can run a chat turn: has a provider-qualified id and is not a non-chat type. */
function isChatModelRow(row: CodaCatalogModel): boolean {
  if (typeof row.fullName !== 'string' || !row.fullName.trim()) {
    return false
  }
  const type = typeof row.type === 'string' ? row.type.trim().toLowerCase() : ''
  return type === '' || !NON_CHAT_MODEL_TYPES.has(type)
}

/** Parse one catalog file's contents into picker rows; provider-grouped, so ids stay unique. */
export function parseCodaCatalogModels(content: string): CommitMessageModel[] {
  let parsed: CodaCatalogFile
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.providersWithModels)) {
    return []
  }
  const models: CommitMessageModel[] = []
  for (const providerEntry of parsed.providersWithModels) {
    if (!isRecord(providerEntry) || !isRecord(providerEntry.provider)) {
      continue
    }
    if (!Array.isArray(providerEntry.models)) {
      continue
    }
    for (const row of providerEntry.models) {
      if (!isRecord(row)) {
        continue
      }
      const catalogRow: CodaCatalogModel = row
      if (!isChatModelRow(catalogRow)) {
        continue
      }
      const id = typeof catalogRow.fullName === 'string' ? catalogRow.fullName.trim() : ''
      if (!id) {
        continue
      }
      const name = typeof catalogRow.name === 'string' ? catalogRow.name.trim() : ''
      const contextWindow =
        typeof catalogRow.contextWindow === 'number' &&
        Number.isFinite(catalogRow.contextWindow) &&
        catalogRow.contextWindow > 0
          ? catalogRow.contextWindow
          : null
      const description =
        typeof catalogRow.description === 'string' && catalogRow.description.trim()
          ? catalogRow.description.trim()
          : null
      models.push({
        id,
        label: name || labelFromModelId(id),
        ...(description ? { description } : {}),
        isDefault: id === CODA_DEFAULT_MODEL_ID || undefined,
        ...(contextWindow !== null ? { contextWindowTokens: contextWindow } : {})
      })
    }
  }
  return models
}
