import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type {
  CommitMessageModelCapability,
  ThinkingLevel
} from '../../../source-control/ai/generation/commit-message-agent-spec'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from './agent-session-option-catalog-types'
import { ompThinkingLabel, parseOmpModelList } from '../model-catalog/omp-model-list-probe'
import { OMP_THINKING_LEVELS } from '../reconciliation/structured-agent-session-effective-effort'

/** Every level `omp --thinking` accepts. */
const ompThinkingChoices = () =>
  OMP_THINKING_LEVELS.map((level) => ({ value: level, label: ompThinkingLabel(level) }))

/** A model's effort menu: its own thinking ladder when the listing states one, every level
 *  otherwise. The listing names no default tier, so none is claimed and OMP's own config
 *  decides what a launch that sends no tier runs. */
function ompEffort(levels?: readonly ThinkingLevel[]): CatalogOption {
  return {
    id: 'effort',
    label: 'Thinking',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices: levels?.length
        ? levels.map(({ id, label }) => ({ value: id, label }))
        : ompThinkingChoices(),
      // OMP's own config decides the level when none is sent; no listed choice stands for it.
      defaultValue: ''
    },
    apply: agentChoiceCliApply(
      'omp',
      [{ kind: 'value', names: ['--thinking'], lift: 'separate-and-long-equals' }],
      '--thinking'
    )
  }
}

/** A listed model carries its own ladder, so its menu stops at that model's ceiling; a row
 *  that states none falls back to every level. */
function ompModelOptions(model: CommitMessageModelCapability): CatalogOption[] {
  return [ompEffort(model.thinkingLevels)]
}

/** Private enrichment-gate parser; actual probes parse through agent-model-probe-spec.ts. */
function parseOmpCatalogModels(stdout: string): CatalogModel[] {
  return parseOmpModelList(stdout).map((model) => ({ ...model, options: ompModelOptions(model) }))
}

export const OMP_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // OMP models depend on configured provider keys; unknown /model IDs fail. Seed none, discover picker rows, and retain the hook-reported current model.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'omp',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    // OMP only opens its TUI picker for /model; our extension applies the exact selector.
    midSession: { kind: 'command', build: (value) => `/orca-model ${String(value)}` }
  },
  // Saved model IDs remain launch selections even when discovery no longer lists them.
  discoveredModelsAreAuthoritative: true,
  modelOptionsFromListing: ompModelOptions,
  unknownModelOptions: [ompEffort()],
  listModels: { command: 'omp models --json', parse: parseOmpCatalogModels }
}
