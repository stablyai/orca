import {
  ENDPOINT_PROFILE_AGENTS,
  ENDPOINT_PROFILE_AGENT_PROTOCOLS,
  type EndpointProfileAgent,
  type EndpointProfileProtocol
} from './endpoint-profile-types'

export type EndpointProfilePreset = {
  id: string
  label: string
  protocol: EndpointProfileProtocol
  baseUrl: string
  /** Shown as the key field's placeholder. */
  keyPlaceholder?: string
  agents: EndpointProfileAgent[]
  /** An OpenAI-compatible base that lists the vendor's models with the same key, for an
   *  Anthropic-compatible route that has no `/v1/models` of its own. */
  modelsBaseUrl?: string
}

/** The agents that speak `protocol`; the host refuses a profile listing any other. */
export function endpointProfileAgentsFor(
  protocol: EndpointProfileProtocol
): EndpointProfileAgent[] {
  return ENDPOINT_PROFILE_AGENTS.filter(
    (agent) => ENDPOINT_PROFILE_AGENT_PROTOCOLS[agent] === protocol
  )
}

function vendor(
  id: string,
  name: string,
  routes: readonly (readonly [EndpointProfileProtocol, string])[],
  extra: Pick<EndpointProfilePreset, 'modelsBaseUrl'> = {}
): EndpointProfilePreset[] {
  return routes.map(([protocol, baseUrl]) => ({
    id: `${id}-${protocol}`,
    label: `${name} (${protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'}-compatible)`,
    protocol,
    baseUrl,
    agents: endpointProfileAgentsFor(protocol),
    ...(protocol === 'anthropic' ? extra : {})
  }))
}

// Each base URL is the one the vendor's own docs give for that protocol; Anthropic-compatible
// bases omit `/v1`, which Claude Code appends.
export const ENDPOINT_PROFILE_PRESETS: readonly EndpointProfilePreset[] = [
  {
    id: 'qwencloud-token-plan-intl-openai',
    label: 'QwenCloud Token Plan (OpenAI-compatible)',
    protocol: 'openai',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
    keyPlaceholder: 'sk-sp-...',
    agents: endpointProfileAgentsFor('openai')
  },
  {
    id: 'qwencloud-token-plan-intl-anthropic',
    label: 'QwenCloud Token Plan (Anthropic-compatible)',
    protocol: 'anthropic',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
    keyPlaceholder: 'sk-sp-...',
    agents: endpointProfileAgentsFor('anthropic')
  },
  ...vendor('openrouter', 'OpenRouter', [
    ['anthropic', 'https://openrouter.ai/api'],
    ['openai', 'https://openrouter.ai/api/v1']
  ]),
  ...vendor('deepseek', 'DeepSeek', [
    ['anthropic', 'https://api.deepseek.com/anthropic'],
    ['openai', 'https://api.deepseek.com']
  ]),
  ...vendor('zai', 'Z.ai GLM', [['anthropic', 'https://api.z.ai/api/anthropic']]),
  ...vendor('zai-coding-plan', 'Z.ai GLM Coding Plan', [
    ['openai', 'https://api.z.ai/api/coding/paas/v4']
  ]),
  ...vendor('zai-api', 'Z.ai GLM API', [['openai', 'https://api.z.ai/api/paas/v4']]),
  ...vendor(
    'moonshot',
    'Moonshot Kimi',
    [
      ['anthropic', 'https://api.moonshot.ai/anthropic'],
      ['openai', 'https://api.moonshot.ai/v1']
    ],
    { modelsBaseUrl: 'https://api.moonshot.ai/v1' }
  ),
  ...vendor('minimax', 'MiniMax', [
    ['anthropic', 'https://api.minimax.io/anthropic'],
    ['openai', 'https://api.minimax.io/v1']
  ]),
  ...vendor('groq', 'Groq', [['openai', 'https://api.groq.com/openai/v1']]),
  ...vendor('together', 'Together AI', [
    ['anthropic', 'https://api.together.ai'],
    ['openai', 'https://api.together.ai/v1']
  ]),
  ...vendor('fireworks', 'Fireworks AI', [
    ['anthropic', 'https://api.fireworks.ai/inference'],
    ['openai', 'https://api.fireworks.ai/inference/v1']
  ])
]

export function endpointProfilePreset(id: string | undefined): EndpointProfilePreset | undefined {
  return id === undefined ? undefined : ENDPOINT_PROFILE_PRESETS.find((preset) => preset.id === id)
}
