import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

export const ENDPOINT_PROFILE_PROTOCOLS = ['openai', 'anthropic'] as const
export type EndpointProfileProtocol = (typeof ENDPOINT_PROFILE_PROTOCOLS)[number]

export const ENDPOINT_PROFILE_AGENTS = ['claude', 'qwen-code'] as const
export type EndpointProfileAgent = (typeof ENDPOINT_PROFILE_AGENTS)[number]

export const ENDPOINT_PROFILE_API_KEY_MAX_LENGTH = 4_096

/** What the host seals. Only main and RPC handlers on the host see `apiKey`. */
export type EndpointProfile = {
  id: string
  label: string
  protocol: EndpointProfileProtocol
  baseUrl: string
  apiKey: string
  models?: string[]
  presetId?: string
  agents: EndpointProfileAgent[]
  /** Sent to the agent as its model; chosen from `models`. */
  defaultModel?: string
  /** Automations and bots may use the profile; off unless the person opts in. */
  allowAutomations?: boolean
}

/** The profile each agent's new sessions use; an agent without one keeps its own configuration. */
export type EndpointProfileActiveIds = Partial<Record<EndpointProfileAgent, string>>

/** Persisted in GlobalSettings; absent means each agent's own configuration. */
export type EndpointProfileGlobalSettings = {
  activeEndpointProfileIds?: EndpointProfileActiveIds
}

/** What every client sees: the key is reduced to a hint. */
export type EndpointProfileSummary = Omit<EndpointProfile, 'apiKey'> & {
  /** Like `sk-…a1b2`; null when the key is too short to show any part of. */
  keyHint: string | null
}

export type EndpointProfilesState = {
  profiles: EndpointProfileSummary[]
  /** Ids of profiles that still exist; hosts that predate selection omit it. */
  active?: EndpointProfileActiveIds
  protection: SecretAtRestProtection | null
  /** Set when the saved file cannot be opened here; 'sealed-elsewhere' means desktop vs orcad mismatch. */
  unreadable?: 'sealed-elsewhere' | 'unreadable'
  /** True when host details could not be read from an older host. */
  detailsUnavailable?: boolean
}

export type EndpointProfileAddInput = {
  label: string
  protocol: EndpointProfileProtocol
  baseUrl: string
  apiKey: string
  presetId?: string
  agents: EndpointProfileAgent[]
}

export type EndpointProfileUpdateInput = {
  id: string
  label?: string
  agents?: EndpointProfileAgent[]
  /** null clears it. */
  defaultModel?: string | null
  allowAutomations?: boolean
}

/** `id: null` returns the agent to its own configuration. */
export type EndpointProfileSelectInput = {
  agent: EndpointProfileAgent
  id: string | null
}

export type EndpointProfileTestResult =
  | { ok: true; models: string[] }
  | { ok: false; error: string }
