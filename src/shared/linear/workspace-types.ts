import type { LinearConnectionChoice } from './connection-choice'
import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'
export type LinearViewer = {
  displayName: string
  email: string | null
  organizationId?: string
  organizationName: string
  organizationUrlKey?: string
}

export type LinearWorkspace = LinearViewer & {
  id: string
  organizationId: string
  isLegacy?: true
  /** Reached through the Linear MCP server in this host's Claude Code: no key in Orca. */
  viaClaude?: true
  credentialRevision?: number
}

export type LinearConnectArgs = { apiKey: string } | { viaClaude: true }

export type LinearWorkspaceSelection = (string & {}) | 'all'
export type LinearConcreteWorkspaceId = string

export type LinearWorkspaceError = {
  workspaceId: string
  workspaceName?: string
  type: 'auth' | 'rate_limited' | 'network' | 'unknown'
  message: string
}

export type LinearCollectionResult<T> = {
  items: T[]
  errors?: LinearWorkspaceError[]
  hasMore?: boolean
}

export type LinearConnectionStatus = {
  connected: boolean
  viewer: LinearViewer | null
  workspaces?: LinearWorkspace[]
  activeWorkspaceId?: string | null
  selectedWorkspaceId?: LinearWorkspaceSelection | null
  // Explain token decrypt failures while retaining saved connection metadata.
  credentialError?: string
  // Plaintext means some tokens are unsealed; absent from older hosts means unknown, never sealed.
  credentialProtection?: SecretAtRestProtection | null
  // Null means never picked. COMPAT(linear-connection-choice): absent from older hosts; remove once hosts before v1.4.215 are refused.
  connectionChoice?: LinearConnectionChoice | null
}

/** Key only fields changing Linear read results; full linearStatusScopeSignature also hashes viewer/workspace metadata and churns on irrelevant edits. */
export function linearWorkspaceScopeSignature(
  status: Pick<
    LinearConnectionStatus,
    | 'connected'
    | 'credentialError'
    | 'activeWorkspaceId'
    | 'selectedWorkspaceId'
    | 'workspaces'
    | 'viewer'
  >
): string {
  return JSON.stringify({
    connected: status.connected === true,
    credentialError: status.credentialError ?? null,
    workspaceId: status.selectedWorkspaceId ?? status.activeWorkspaceId ?? null,
    // Why: under 'all', URL lookup still falls back to the active workspace, so it must key reads too.
    activeWorkspaceId: status.activeWorkspaceId ?? null,
    // Why: URL resolution routes by organizationUrlKey, and credentialRevision changes what a read returns.
    viewerOrganizationUrlKey: status.viewer?.organizationUrlKey ?? null,
    workspaces: (status.workspaces ?? [])
      .map((workspace) =>
        [
          workspace.id,
          workspace.organizationUrlKey ?? '',
          workspace.credentialRevision ?? 0,
          workspace.viaClaude ? 'claude' : ''
        ].join('\u001f')
      )
      .sort()
  })
}

export type LinearWorkflowState = {
  id: string
  name: string
  type: string
  color: string
  position: number
}

export type LinearLabel = {
  id: string
  name: string
  color: string
}

export type LinearMember = {
  id: string
  displayName: string
  name?: string
  email?: string
  avatarUrl?: string
}

export type LinearTeam = {
  id: string
  workspaceId?: string
  workspaceName?: string
  name: string
  key: string
  url?: string
  /** Its connection cannot create or change issues. */
  readOnly?: true
}
