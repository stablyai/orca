import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import { labelFromModelId } from './model-id-label'

// `devin models list` prints indented variant rows per family; `--format json` is newer than the minimum supported CLI.
export const DEVIN_MODEL_LIST_ARGS = ['models', 'list']

const AVAILABLE_MODELS_HEADER = /^Available models \(\d+ families\)\s*$/
// Variant rows are indented `uid  label  [context, cost]`; family headers, `aliases:` lines and the footer are not.
const MODEL_ROW = /^\s+(\S+)\s+(.+?)\s*\[[^\]]*\]\s*$/

export function parseDevinModelList(stdout: string): CommitMessageModel[] {
  const lines = stdout.split(/\r?\n/)
  const headerIndex = lines.findIndex((line) => AVAILABLE_MODELS_HEADER.test(line.trim()))
  if (headerIndex === -1) {
    return []
  }
  const byId = new Map<string, CommitMessageModel>()
  for (const line of lines.slice(headerIndex + 1)) {
    const match = MODEL_ROW.exec(line)
    const id = match?.[1]
    if (!id) {
      continue
    }
    const label = match[2].trim()
    if (byId.has(id)) {
      continue
    }
    byId.set(id, { id, label: label || labelFromModelId(id) })
  }
  return [...byId.values()]
}
