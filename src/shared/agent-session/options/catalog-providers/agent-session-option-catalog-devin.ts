import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogModel } from './agent-session-option-catalog-types'
import { parseDevinModelList } from '../model-catalog/devin-model-list-probe'

// Private enrichment-gate parser with option-free rows; actual probes parse through agent-model-probe-spec.ts.
function parseDevinCatalogModels(stdout: string): CatalogModel[] {
  return parseDevinModelList(stdout).map((model) => ({ ...model, options: [] }))
}

export const DEVIN_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Models are account-scoped; seed none, discover the CLI listing, and keep launch picks for unlisted ids.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'devin',
      [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
      '--model'
    ),
    // Devin's own in-session command accepts the same fuzzy names as --model.
    midSession: { kind: 'command', build: (value) => `/model ${String(value)}` }
  },
  // Reasoning level is embedded in the model id; there is no separate effort flag.
  discoveredModelsAreAuthoritative: true,
  listModels: { command: 'devin models list', parse: parseDevinCatalogModels }
}
