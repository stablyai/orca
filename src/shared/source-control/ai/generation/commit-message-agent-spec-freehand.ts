import { labelFromModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import type { CommitMessageAgentSpec, CommitMessageModel } from './commit-message-agent-spec'
import { withOpenAiThinking } from './commit-message-model-parsers'

const FREEHAND_MODEL_LINE_RE = /^(\S+)(?:\s+\((.+)\))?$/

/** Parses `freehand models` lines: `slug` or `slug  (Display Name)`. */
export function parseFreehandModels(stdout: string): CommitMessageModel[] {
  const seen = new Set<string>()
  const models: CommitMessageModel[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const match = FREEHAND_MODEL_LINE_RE.exec(line)
    if (!match) {
      continue
    }
    const id = match[1]
    if (!id || seen.has(id)) {
      continue
    }
    seen.add(id)
    const displayName = match[2]?.trim()
    models.push({
      id,
      label: displayName || labelFromModelId(id),
      ...withOpenAiThinking(id)
    })
  }
  return models
}

export const FREEHAND_COMMIT_MESSAGE_AGENT_SPEC: CommitMessageAgentSpec = {
  id: 'freehand',
  modelFlag: [{ aliases: ['--model'] }],
  effortFlag: [{ aliases: ['--effort'] }],
  label: 'Freehand',
  binary: 'freehand',
  // `-p -` reads the task from stdin and writes only the final reply to stdout, avoiding argv limits.
  promptDelivery: 'stdin',
  buildArgs: ({ model, thinkingLevel }) => [
    '-p',
    '-',
    ...(model && model !== 'default' ? ['--model', model] : []),
    ...(thinkingLevel ? ['--effort', thinkingLevel] : [])
  ],
  singletonOptions: [['--model'], ['--effort']],
  modelSource: 'dynamic',
  // `freehand models` prints one model per line (`slug` or `slug  (display name)`) without syncing.
  modelDiscovery: { binary: 'freehand', args: ['models'], parse: parseFreehandModels },
  models: [{ id: 'default', label: 'Config default' }],
  defaultModelId: 'default'
}
