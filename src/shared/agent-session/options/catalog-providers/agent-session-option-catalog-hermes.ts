import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// Why: a Hermes terminal can start on a picked model (`hermes -m <model>`), as its chats can.
export const HERMES_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'hermes',
      [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
      '--model'
    )
  }
}
