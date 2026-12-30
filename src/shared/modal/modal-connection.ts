import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

/** A Modal API token: the id is shown in Modal's dashboard, the secret only once. */
export type ModalToken = { tokenId: string; tokenSecret: string }

/** What `modal token info` says about the token in use. */
export type ModalAccount = {
  tokenId: string | null
  workspace: string | null
  /** The user or service user the token belongs to. */
  identity: string | null
}

export const MODAL_FAILURE_COPY = {
  notConnected: 'Modal is not connected on this Orca host. Run `orca modal connect` first.',
  cliMissing:
    'The `modal` command was not found on this Orca host. Install it (https://modal.com/docs/guide), then try again.',
  tokenRejected: 'Modal rejected this token. Check the token id and secret, then try again.',
  unreachable: 'Could not reach Modal. Check the connection, then try again.',
  timedOut: 'The `modal` command did not answer in time.',
  unexpectedAnswer: 'The `modal` command answered in a form Orca does not understand.',
  failed: 'The `modal` command failed.'
} as const

export type ModalFailureCode = keyof typeof MODAL_FAILURE_COPY

/** `detail` is the CLI's own last words, with the token secret removed. */
export type ModalFailure = { ok: false; code: ModalFailureCode; error: string; detail?: string }

export type ModalConnectResult = { ok: true; account: ModalAccount } | ModalFailure

export type ModalConnectionStatus =
  | { connected: false }
  | {
      connected: true
      credentialProtection: SecretAtRestProtection | null
      /** A live check of the saved token; its failure does not mean the token was removed. */
      check: { ok: true; account: ModalAccount } | ModalFailure
    }

/** A running Modal container; Sandboxes and Function containers are listed alike. */
export type ModalContainer = {
  containerId: string
  appId: string | null
  appName: string | null
  /** As Modal printed it (ISO-like, local zone); null while the container is pending. */
  startedAt: string | null
}

export type ModalContainerListResult = { ok: true; containers: ModalContainer[] } | ModalFailure
