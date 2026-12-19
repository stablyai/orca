import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

const GAJAE_CODE_EFFORT_LEVELS: readonly string[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]
const GAJAE_CODE_EFFORT_LEVEL_SET: ReadonlySet<string> = new Set(GAJAE_CODE_EFFORT_LEVELS)

// GJC ACP reports the current model's thought_level menu; launch args carry a preselected model
// and thinking level into the session.
const GAJAE_CODE_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Thinking',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: GAJAE_CODE_EFFORT_LEVELS.map((level) => ({ value: level, label: level })),
    defaultValue: 'high'
  },
  apply: agentChoiceCliApply(
    'gajae-code',
    [
      {
        kind: 'value',
        names: ['--thinking'],
        lift: 'separate-and-long-equals',
        recognizes: (value) => GAJAE_CODE_EFFORT_LEVEL_SET.has(value)
      }
    ],
    '--thinking'
  )
}

export const GAJAE_CODE_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // GJC models depend on the account's providers/keys; `gjc --list-models` seeds discovery.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'gajae-code',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    )
  },
  unknownModelOptions: [GAJAE_CODE_EFFORT]
}
