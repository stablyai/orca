/** The only credential header values Saelix Connect v1 allows. */
export type SaelixConnectAuthenticationHeader = 'x-api-key' | 'Authorization'

export type SaelixConnectAuthenticationMethod = {
  type: 'api-key'
  header: SaelixConnectAuthenticationHeader
  scheme?: 'Bearer'
  scopes?: string[]
  description?: string
}

export type SaelixConnectApplication = {
  id: string
  name: string
  version?: string
  vendor?: string
}

export type SaelixConnectInstallation = {
  id: string
  createdAt?: string
}

export type SaelixConnectApi = {
  baseUrl: string
  contractVersion: '1'
  /** Absent or empty means the instance accepts no integration credential. */
  authentication?: SaelixConnectAuthenticationMethod[]
}

export type SaelixConnectWeb = {
  baseUrl: string
}

export type SaelixConnectRestInterface = {
  available: true
  openapiUrl?: string | null
}

export type SaelixConnectMcpInterface =
  | { available: false }
  | {
      available: true
      url: string
      transport: 'streamable-http'
      catalog?: boolean
      oauthResourceMetadataUrl?: string
    }

export type SaelixConnectInterfaces = {
  rest: SaelixConnectRestInterface
  mcp?: SaelixConnectMcpInterface
}

export type SaelixConnectProfile = {
  id: string
  version: string
}

export type SaelixConnectCapability = {
  name: string
  version: number
  tier: 'core' | 'optional'
  description?: string
}

export type SaelixConnectIdentifierExample = {
  projectRef: string
  projectKey: string
  teamRef?: string
  routePath: string
  browserUrl: string
}

export type SaelixConnectIdentifiers = {
  projectId: 'opaque-string'
  projectRef: 'opaque-route-reference'
  projectKey: 'human-key'
  teamRef: 'optional-segment'
  issueId: 'opaque-string'
  humanIssue: string
  canonicalUriScheme: 'saelix-connect'
  issueUrlTemplate: string
  projectUrlTemplate: string
  example: SaelixConnectIdentifierExample
}

export type SaelixConnectLimits = {
  defaultPageSize: number
  maxPageSize: number
  issueDescriptionMaxChars: number
  commentMaxChars: number
  attachmentMaxBytes: number
  requestTimeoutSeconds: number
  requestsPerMinute: number
  cursorMaxLength: number
  idempotencyRetentionHours: number
}

export type SaelixConnectCompatibility = {
  supportedMajors: number[]
  minimumProtocolVersion: string
  deprecationNoticeDays: number
  additiveFields: true
}

export type SaelixConnectManifest = {
  protocol: 'saelix-connect'
  protocolVersion: string
  application: SaelixConnectApplication
  installation: SaelixConnectInstallation
  api: SaelixConnectApi
  web: SaelixConnectWeb
  interfaces: SaelixConnectInterfaces
  profiles?: SaelixConnectProfile[]
  capabilities: SaelixConnectCapability[]
  identifiers?: SaelixConnectIdentifiers
  limits: SaelixConnectLimits
  compatibility: SaelixConnectCompatibility
}
