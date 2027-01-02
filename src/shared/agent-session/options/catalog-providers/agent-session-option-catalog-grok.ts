import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from './agent-session-option-catalog-types'
import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'
import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import { parseGrokModelList } from '../model-catalog/grok-model-list-probe'

// Omit none (untranslated), minimal and max (no seeded grok model advertises it) from the canonical effort ladder.
const GROK_EFFORT_CHOICES = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' }
]

// Expose each model's supported effort range.
function grokEffort(ceiling: 'high' | 'xhigh', floor: 'low' | 'medium' = 'low'): CatalogOption {
  const floorIndex = GROK_EFFORT_CHOICES.findIndex((choice) => choice.value === floor)
  const ceilingIndex = GROK_EFFORT_CHOICES.findIndex((choice) => choice.value === ceiling)
  return {
    // Keep effort: strict LaunchPreferences drops/rejects novel IDs at client/wire boundaries.
    id: 'effort',
    label: 'Reasoning effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices: GROK_EFFORT_CHOICES.slice(floorIndex, ceilingIndex + 1),
      // Every grok model defaults to high; an untouched picker must not silently escalate.
      defaultValue: 'high'
    },
    apply: {
      ...agentChoiceCliApply(
        'grok',
        [
          {
            kind: 'value',
            names: ['--effort', '--reasoning-effort'],
            lift: 'separate-and-long-equals'
          }
        ],
        '--reasoning-effort'
      ),
      midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
    }
  }
}

// Private enrichment-gate parser; actual probes parse through agent-model-probe-spec.ts.
function parseGrokCatalogModels(stdout: string): CatalogModel[] {
  return parseGrokModelList(stdout).map((model) => ({ ...model, options: [] }))
}

const GROK_BUILTIN_MODEL_DESCRIPTIONS = {
  'grok-4.7': "xAI's latest frontier model",
  'grok-4.6': "xAI's previous frontier model",
  'grok-4.5': 'An earlier xAI frontier model'
} as const

export const GROK_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Account and model config scope access; seed verified models and discover the rest.
  models: [
    {
      id: 'grok-4.7',
      label: 'Grok 4.7',
      description: GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.7'],
      isDefault: true,
      options: [grokEffort('xhigh', 'medium')]
    },
    {
      id: 'grok-4.6',
      label: 'Grok 4.6',
      description: GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.6'],
      options: [grokEffort('xhigh')]
    },
    {
      id: 'grok-4.5',
      label: 'Grok 4.5',
      description: GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.5'],
      options: [grokEffort('high')]
    }
  ],
  modelApply: {
    ...agentChoiceCliApply(
      'grok',
      [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
      '-m'
    ),
    // agent-picker replaces the list and never persists a model, preventing -m emission.
    midSession: { kind: 'command', build: (value) => `/model ${String(value)}` }
  },
  // Supply the picker menu for IDs absent from the launch seed; unsupported tiers warn.
  unknownModelOptions: [grokEffort('xhigh')],
  // Custom BYOK models can advertise max; grok parses it and warns, never fails, where a model lacks it.
  unknownModelLaunchOnlyEfforts: ['max'],
  // Authoritative discovery must retire stale IDs because grok fails launch on them.
  discoveredModelsAreAuthoritative: true,
  // Match the CLI's reported Default model and (default) row marker.
  defaultModelIsCliDefault: true,
  listModels: { command: 'grok models', parse: parseGrokCatalogModels }
}

export function translateGrokBuiltinModelDescription(
  modelId: string,
  description: string | undefined,
  t: CopyTranslate = englishTranslate
): string | undefined {
  if (!description) {
    return description
  }
  switch (modelId) {
    case 'grok-4.7':
      return description === GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.7']
        ? t('agentOptions.modelDescription.grok47', "xAI's latest frontier model")
        : description
    case 'grok-4.6':
      return description === GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.6']
        ? t('agentOptions.modelDescription.grok46', "xAI's previous frontier model")
        : description
    case 'grok-4.5':
      return description === GROK_BUILTIN_MODEL_DESCRIPTIONS['grok-4.5']
        ? t('agentOptions.modelDescription.grok45', 'An earlier xAI frontier model')
        : description
    default:
      return description
  }
}
