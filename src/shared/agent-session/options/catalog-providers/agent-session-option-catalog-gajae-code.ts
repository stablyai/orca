import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import { removeAgentArgOption } from '../launch/agent-session-option-agent-args'
import { gajaeCodeModelSelection, gajaeCodePresetModelId } from './gajae-code-model-id'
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
  models: [],
  modelApply: {
    cli: [
      {
        kind: 'value',
        names: ['--model'],
        lift: 'separate-and-long-equals',
        recognizes: (id) => gajaeCodeModelSelection(id).kind === 'model'
      },
      {
        kind: 'value',
        names: ['--mpreset'],
        lift: 'separate-and-long-equals',
        decode: gajaeCodePresetModelId
      }
    ],
    launchArgs: (value) => {
      const { kind, id } = gajaeCodeModelSelection(String(value))
      return [kind === 'preset' ? '--mpreset' : '--model', id]
    },
    removeAgentArgs: (tokens) => {
      const withoutPreset = removeAgentArgOption('gajae-code', tokens, ['--mpreset'])
      // --default belongs to the raw preset, never to the replacement picker selection.
      const kept =
        withoutPreset.length === tokens.length
          ? withoutPreset
          : removeAgentArgOption('gajae-code', withoutPreset, ['--default'], undefined, false)
      return removeAgentArgOption('gajae-code', kept, ['--model', '--provider'])
    }
  },
  unknownModelOptions: [GAJAE_CODE_EFFORT]
}
