import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import type { CatalogModel } from '../catalog-providers/agent-session-option-catalog-types'
import { labelFromModelId } from './model-id-label'

// qodercli/qoderclicn expose only this plain-text listing; no JSON form exists.
export const QODER_MODEL_LIST_ARGS = ['--list-models']

const LISTING_HEADER = 'MODEL'
const ROW_KEY_MAX_LENGTH = 40

/**
 * Parse `qodercli --list-models`. A row reads `key`, or `Display Name (key)` when the CLI names the
 * model differently; the key in parentheses is the value `--model` accepts.
 */
export function parseQoderModelList(stdout: string): CommitMessageModel[] {
  const lines = stdout.split(/\r?\n/)
  const headerIndex = lines.findIndex((line) => line.trim() === LISTING_HEADER)
  // Require the header so login/update notices cannot read as model rows.
  if (headerIndex === -1) {
    return []
  }
  const byId = new Map<string, CommitMessageModel>()
  for (const line of lines.slice(headerIndex + 1)) {
    const row = parseQoderModelRow(line.trim())
    if (!row) {
      continue
    }
    byId.set(row.id, row)
  }
  return [...byId.values()]
}

function parseQoderModelRow(line: string): CommitMessageModel | null {
  if (!line) {
    return null
  }
  const suffix = /^(.+?)\s+\(([^()\s]+)\)$/.exec(line)
  if (suffix) {
    const [, displayName, key] = suffix
    // The key is the model's selector; the display name is what the CLI shows for the same row.
    if (isQoderModelKey(key)) {
      return { id: key, label: displayName.trim() || labelFromModelId(key) }
    }
    return null
  }
  return isQoderModelKey(line) ? { id: line, label: labelFromModelId(line) } : null
}

/** Picker rows carry no option menus; the model key is the whole selector. */
export function parseQoderCatalogModels(stdout: string): CatalogModel[] {
  return parseQoderModelList(stdout).map((model) => ({ ...model, options: [] }))
}

/** Keys are single tokens, so a free-form notice line with spaces cannot become a launchable id. */
function isQoderModelKey(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= ROW_KEY_MAX_LENGTH &&
    !/\s/.test(value) &&
    // The CLI truncates long keys inside the parentheses, so a trailing ellipsis is not a real key.
    !value.endsWith('…')
  )
}
