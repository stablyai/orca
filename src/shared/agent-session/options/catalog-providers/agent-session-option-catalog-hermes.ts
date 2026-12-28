import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const HERMES_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'hermes',
    [{ kind: 'value', names: ['-m', '--model'], lift: 'never' }],
    '-m'
  ),
  // Hermes rejects --reasoning with --tui. Chat checks the selected model's ACP menu.
  unknownModelLaunchOnlyEfforts: [
    'default',
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    'ultra',
    'persistent'
  ]
}
