import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

/** The workspace an internal integration token belongs to. Never carries the token. */
export type NotionWorkspace = {
  botId: string
  botName: string | null
  workspaceName: string | null
}

/** `shared`: the connection from before organisations had their own, not yet given to one of them. */
export type NotionOrganisationScope = 'own' | 'shared'

/** Absent from clients that predate organisations: the shared connection then applies. */
export type NotionOrganisationArgs = { organisationId?: string }

export type NotionConnectionStatus = {
  connected: boolean
  workspace: NotionWorkspace | null
  credentialError?: string
  credentialProtection?: SecretAtRestProtection | null
  /** Only in answers for an organisation. */
  scope?: NotionOrganisationScope
  /** The organisations the shared connection can go to, when the user has to choose. */
  candidates?: { id: string; name: string }[]
}

export type NotionConnectArgs = NotionOrganisationArgs & { token: string }

export type NotionAssignConnectionResult = { ok: true } | { ok: false; error: string }

export type NotionConnectResult =
  | { ok: true; workspace: NotionWorkspace }
  | { ok: false; error: string }
