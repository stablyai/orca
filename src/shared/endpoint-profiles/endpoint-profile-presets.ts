import type { EndpointProfileAgent, EndpointProfileProtocol } from './endpoint-profile-types'

export type EndpointProfilePreset = {
  id: string
  label: string
  protocol: EndpointProfileProtocol
  baseUrl: string
  /** Shown as the key field's placeholder. */
  keyPlaceholder: string
  agents: EndpointProfileAgent[]
}

export const ENDPOINT_PROFILE_PRESETS: readonly EndpointProfilePreset[] = [
  {
    id: 'qwencloud-token-plan-intl-openai',
    label: 'QwenCloud Token Plan (OpenAI-compatible)',
    protocol: 'openai',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
    keyPlaceholder: 'sk-sp-...',
    agents: ['qwen-code']
  },
  {
    id: 'qwencloud-token-plan-intl-anthropic',
    label: 'QwenCloud Token Plan (Anthropic-compatible)',
    protocol: 'anthropic',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
    keyPlaceholder: 'sk-sp-...',
    agents: ['claude']
  }
]
