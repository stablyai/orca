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
}

/** What every client sees: the key is reduced to a hint. */
export type EndpointProfileSummary = Omit<EndpointProfile, 'apiKey'> & {
  /** Like `sk-…a1b2`; null when the key is too short to show any part of. */
  keyHint: string | null
}

export type EndpointProfilesState = {
  profiles: EndpointProfileSummary[]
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
}

export type EndpointProfileTestResult =
  | { ok: true; models: string[] }
  | { ok: false; error: string }
