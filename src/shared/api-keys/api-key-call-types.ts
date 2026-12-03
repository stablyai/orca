/** What `orca keys list`, `orca http --key` and `orca keys run` get back from Orca. */
import type { ApiKeyAgentView } from './api-keys-types'

/** Base64 of this still fits the local CLI's 1 MiB request limit. */
export const API_KEY_HTTP_MAX_REQUEST_BYTES = 512 * 1024
export const API_KEY_HTTP_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
export const API_KEY_HTTP_TIMEOUT_MS = 60_000
/** A person may take a while to answer the confirm; the CLI waits for it plus the request. */
export const API_KEY_CALL_RPC_TIMEOUT_MS = 5 * 60_000 + API_KEY_HTTP_TIMEOUT_MS

export type ApiKeyHttpResponse = {
  status: number
  /** Lowercase names. Any copy of the key in a value reads `[redacted]`. */
  headers: Record<string, string>
  body: string
  /** base64 when the body is not valid UTF-8. */
  bodyEncoding: 'utf8' | 'base64'
}

export type ApiKeyCallFailureStatus =
  /** The key's access is never, the person declined, or Orca could not ask. */
  | 'denied'
  | 'no_key'
  | 'host_not_allowed'
  /** The key is not set to allow this HTTP method (Settings > API keys). */
  | 'method_not_allowed'
  | 'timeout'
  | 'too_large'
  | 'invalid_request'
  /** `keys run` with a key that may not go into an environment. */
  | 'env_not_allowed'
  | 'failed'

export type ApiKeyHttpResult =
  | { status: 'ok'; response: ApiKeyHttpResponse }
  | { status: ApiKeyCallFailureStatus; detail: string }

/** `env` maps each key's envName to its value; only the CLI process that ran `keys run` holds it. */
export type ApiKeyRunEnvResult =
  | { status: 'ok'; env: Record<string, string> }
  | { status: ApiKeyCallFailureStatus; detail: string }

export type ApiKeyListResult =
  | { status: 'ok'; keys: ApiKeyAgentView[] }
  | { status: 'denied' | 'failed'; detail: string }
