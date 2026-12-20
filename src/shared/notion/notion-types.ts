import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

/** The workspace an internal integration token belongs to. Never carries the token. */
export type NotionWorkspace = {
  botId: string
  botName: string | null
  workspaceName: string | null
}

export type NotionConnectionStatus = {
  connected: boolean
  workspace: NotionWorkspace | null
  credentialError?: string
  credentialProtection?: SecretAtRestProtection | null
}

export type NotionConnectArgs = { token: string }

export type NotionConnectResult =
  | { ok: true; workspace: NotionWorkspace }
  | { ok: false; error: string }
