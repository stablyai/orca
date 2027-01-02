import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

export const ENDPOINT_PROFILE_PROTOCOLS = ['openai', 'anthropic'] as const
export type EndpointProfileProtocol = (typeof ENDPOINT_PROFILE_PROTOCOLS)[number]

export const ENDPOINT_PROFILE_AGENTS = ['claude', 'qwen-code', 'pi'] as const
export type EndpointProfileAgent = (typeof ENDPOINT_PROFILE_AGENTS)[number]

/** Orca generates every profile id with randomUUID; nothing else may name a profile or a folder under the managed homes root. */
export const ENDPOINT_PROFILE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isEndpointProfileAgent(agent: string): agent is EndpointProfileAgent {
  return ENDPOINT_PROFILE_AGENTS.some((candidate) => candidate === agent)
}

/** Which wire protocol each agent runs on. */
export const ENDPOINT_PROFILE_AGENT_PROTOCOLS: Record<
  EndpointProfileAgent,
  EndpointProfileProtocol
> = { claude: 'anthropic', 'qwen-code': 'openai', pi: 'openai' }

/** The provider id Qwen Code and Pi know a profile by; their model ids are `<this>/<model>`. */
export const ENDPOINT_PROFILE_PROVIDER_ID = 'orca-endpoint-profile'

/** What the endpoint profile's launch env hands Pi; the extension reads and drops each one. */
export const PI_ENDPOINT_PROFILE_ENV = {
  name: 'ORCA_ENDPOINT_PROFILE_NAME',
  baseUrl: 'ORCA_ENDPOINT_PROFILE_BASE_URL',
  apiKey: 'ORCA_ENDPOINT_PROFILE_API_KEY',
  models: 'ORCA_ENDPOINT_PROFILE_MODELS',
  model: 'ORCA_ENDPOINT_PROFILE_MODEL'
} as const

export function endpointProfileSupportsAgent(
  profile: Pick<EndpointProfile, 'agents' | 'protocol'>,
  agent: EndpointProfileAgent
): boolean {
  return (
    profile.agents.includes(agent) && ENDPOINT_PROFILE_AGENT_PROTOCOLS[agent] === profile.protocol
  )
}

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
