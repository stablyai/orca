import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

// OpenCode spells a model's reasoning variant as `provider/model#variant` on its CLI; the ACP
// server reports the same variant as an `effort` thought_level option. Installing this option
// lets `worker-start --effort` seed a structured worker that runs the requested variant.
const OPENCODE_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
      { value: 'default', label: 'Default' }
    ],
    // OpenCode's own no-override sentinel: an omitted effort keeps the model's variant.
    defaultValue: 'default'
  },
  apply: { composedIntoModel: true }
}

/** OpenCode's CLI takes the variant as `provider/model#variant`, replacing any existing suffix. */
export function composeOpenCodeLaunchModel(modelId: string, effort: unknown): string {
  const variant = typeof effort === 'string' ? effort.trim() : ''
  if (!variant) {
    return modelId
  }
  const base = modelId.split('#')[0]
  return variant === 'default' ? base : `${base}#${variant}`
}

// Why: worker-start needs launch serialization without exposing a new Native Chat option surface.
export const OPENCODE_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'opencode',
      [
        {
          kind: 'value',
          names: ['-m', '--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    )
  },
  unknownModelOptions: [OPENCODE_EFFORT],
  composeModelValue: (modelId, values) => composeOpenCodeLaunchModel(modelId, values.effort)
}
