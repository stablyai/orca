import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import { parseTraeModelList } from '../model-catalog/trae-model-list-probe'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const TRAE_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'trae',
    [
      { kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' },
      { kind: 'config', names: ['-c', '--config'], key: 'model', lift: 'codex-bare-string' }
    ],
    '--model'
  ),
  discoveredModelsAreAuthoritative: true,
  listModels: {
    command: 'traecli models --json',
    parse: (stdout) => parseTraeModelList(stdout).map((model) => ({ ...model, options: [] }))
  }
}
