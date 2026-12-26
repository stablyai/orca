import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'
import {
  QODER_MODEL_LIST_ARGS,
  parseQoderCatalogModels
} from '../model-catalog/qoder-model-list-probe'

// Qoder scopes models to the signed-in account, so the picker seeds none and lists the CLI.
const QODER_MODEL_APPLY = (agent: TuiAgent): AgentSessionOptionCatalog['modelApply'] =>
  agentChoiceCliApply(
    agent,
    [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
    '--model'
  )

export const QODER_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: QODER_MODEL_APPLY('qoder'),
  listModels: {
    command: `qodercli ${QODER_MODEL_LIST_ARGS.join(' ')}`,
    parse: parseQoderCatalogModels
  }
}

export const QODER_CN_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: QODER_MODEL_APPLY('qoder-cn'),
  listModels: {
    command: `qoderclicn ${QODER_MODEL_LIST_ARGS.join(' ')}`,
    parse: parseQoderCatalogModels
  }
}
