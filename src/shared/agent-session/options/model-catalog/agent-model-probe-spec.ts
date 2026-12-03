import {
  getCommitMessageAgentSpec,
  type CommitMessageAgentSpec
} from '../../../source-control/ai/generation/commit-message-agent-spec'
import { GROK_MODEL_LIST_ARGS, parseGrokModelList } from './grok-model-list-probe'
import { OMP_MODEL_LIST_ARGS, parseOmpModelList } from './omp-model-list-probe'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import { CODA_DEFAULT_MODEL_ID } from './coda-model-catalog-reader'

/** Exclude generation inputs so discovery-only agents stay outside the commit-message registry. */
export type AgentModelProbeSpec = Omit<
  CommitMessageAgentSpec,
  'promptDelivery' | 'buildArgs' | 'modelFlag' | 'effortFlag'
>

/** Agents that support model discovery but are not commit-message agents. */
const MODEL_DISCOVERY_ONLY_SPECS: Partial<Record<TuiAgent, AgentModelProbeSpec>> = {
  grok: {
    id: 'grok',
    label: 'Grok',
    binary: 'grok',
    modelSource: 'dynamic',
    modelDiscovery: {
      binary: 'grok',
      args: GROK_MODEL_LIST_ARGS,
      parse: parseGrokModelList
    },
    // Fall back to the catalog seed instead of maintaining a second model list.
    models: [],
    defaultModelId: 'grok-4.7'
  },
  omp: {
    id: 'omp',
    label: 'OMP',
    binary: 'omp',
    modelSource: 'dynamic',
    modelDiscovery: {
      binary: 'omp',
      args: OMP_MODEL_LIST_ARGS,
      parse: parseOmpModelList
    },
    // No OMP model is universal; use discovered first row when a default is required.
    models: [],
    defaultModelId: ''
  },
  // Coda has no models subcommand; its catalog lives at ~/.coda/catalog/<hash>.json.
  // A static spec returns the seed without spawning a CLI; the renderer's catalog read
  // supplies the disk listing through the catalog's listModels parse.
  coda: {
    id: 'coda',
    label: 'Coda',
    binary: 'coda',
    modelSource: 'static',
    models: [],
    defaultModelId: CODA_DEFAULT_MODEL_ID
  }
}

export function getAgentModelProbeSpec(agentId: TuiAgent): AgentModelProbeSpec | undefined {
  const spec = getCommitMessageAgentSpec(agentId) ?? MODEL_DISCOVERY_ONLY_SPECS[agentId]
  if (!spec) {
    return undefined
  }
  // OMP's `default` means the provider configured in its own settings, not a selectable model.
  if (agentId !== 'omp') {
    return spec
  }
  return {
    ...spec,
    models: spec.models.filter((model) => model.id !== 'default'),
    defaultModelId: spec.defaultModelId === 'default' ? '' : spec.defaultModelId
  }
}
