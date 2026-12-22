import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// OpenCode's model variants; `default` keeps the model's own default.
export const OPENCODE_LAUNCH_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'default'
] as const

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
  // Launch-only effort vocabulary; OpenCode resolves per-model variant support at runtime.
  unknownModelLaunchOnlyEfforts: OPENCODE_LAUNCH_EFFORTS
}

// OpenCode 2 applies worker choices to its ACP session before the first task.
export const OPENCODE2_WORKER_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  sessionValidatedEffort: true,
  models: [],
  modelApply: {}
}
