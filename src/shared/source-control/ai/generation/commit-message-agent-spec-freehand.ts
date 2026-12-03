import type { CommitMessageAgentSpec } from './commit-message-agent-spec'
import { parseLineModels } from './commit-message-model-parsers'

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
  // `freehand models` prints one model ID per line from the active provider catalog without syncing.
  modelDiscovery: { binary: 'freehand', args: ['models'], parse: parseLineModels },
  models: [{ id: 'default', label: 'Config default' }],
  defaultModelId: 'default'
}
