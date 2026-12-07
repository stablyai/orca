/**
 * Orca's one list of third-party API keys, stored per Orca profile.
 *
 * Trust layout: the value and note are sealed on their own, each bound to its kind and entry id; the
 * rest sits in one sealed index. Agents see {@link ApiKeyAgentView} only (never a value, never a
 * `never` key). Settings sees every field, and a value only after a re-authenticated reveal. Main
 * unseals a value only at the moment it attaches it to a request it sends; no program's environment
 * ever holds one (see api-key-gateway-env.ts).
 */
import type {
  BrowserPasswordAgentAccess,
  BrowserPasswordAgentAuditApproval,
  BrowserPasswordAgentAuditCaller
} from '../browser/passwords/browser-password-agent-access'
import type { VaultScope } from '../agent-secrets/vault-scope'
import type { ApiKeyDayUsage, ApiKeyHttpMethod } from './api-key-use-limits'

/** The same rule saved logins use: ask (default), never, or allow listed verified bots. */
export type ApiKeyAgentAccess = BrowserPasswordAgentAccess

/** How main puts the value on a request: a header (with an optional prefix such as `Bearer `) or a query param. */
export type ApiKeyAttach =
  | { kind: 'header'; header: string; prefix?: string }
  | { kind: 'query'; param: string }

export type ApiKeyEntry = {
  id: string
  /** Env-var safe and unique, e.g. KALODATA_API_KEY. What agents name the key by. */
  name: string
  /** Display label, e.g. "Kalodata". */
  service: string
  /** Exact https hosts, lowercase, optional `:port`, no wildcards. `orca http --key` reaches only these. */
  allowedHosts: string[]
  attach: ApiKeyAttach
  /**
   * Whether programs may use it through Orca's local gateway (bot launch, `orca keys run`): their
   * environment gets a placeholder and a gateway address, never the value. Default false.
   */
  envAllowed: boolean
  /** The env var the placeholder goes in (the address goes in `<envName>_BASE_URL`); absent means {@link name}. */
  envName?: string
  /** Absent means ask. */
  agentAccess?: ApiKeyAgentAccess
  /** Methods `orca http --key` may send; any other is refused before anyone is asked. */
  allowedMethods: ApiKeyHttpMethod[]
  /** Uses a day an `allow` rule covers; past it each use that day asks a person. Null: no limit. */
  dailyLimit: number | null
  /** Optional scope (`global` when omitted, or `project` / `folder`). */
  scope?: VaultScope
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
  /** Uses on one local day, rewritten on each use. Null until the first use. */
  usage: ApiKeyDayUsage | null
}

/** What `orca keys list` shows an agent. No value, no prefix, no note. */
export type ApiKeyAgentView = {
  name: string
  service: string
  allowedHosts: string[]
  attach: { kind: 'header'; header: string } | { kind: 'query'; param: string }
  envAllowed: boolean
  envName: string
  allowedMethods: ApiKeyHttpMethod[]
  dailyLimit: number | null
  /** Uses so far on the user's local day. */
  usedToday: number
  scope?: VaultScope
}

/** Fields Settings writes on add and edit. */
export type ApiKeyFields = {
  name: string
  service: string
  allowedHosts: string[]
  attach: ApiKeyAttach
  envAllowed: boolean
  envName?: string
  agentAccess: ApiKeyAgentAccess
  allowedMethods: ApiKeyHttpMethod[]
  dailyLimit: number | null
  scope?: VaultScope
}

export type ApiKeyAddInput = ApiKeyFields & { value: string; note?: string }
/** `value` absent keeps the saved one; `note` absent keeps it, '' removes it. */
export type ApiKeyUpdateInput = ApiKeyFields & {
  id: string
  value?: string
  note?: string
}

export type ApiKeysStatus = { available: true } | { available: false; reason: string }

export type ApiKeyStoreFailure =
  | { ok: false; reason: 'unavailable'; message: string }
  | { ok: false; reason: 'not-found' }
  /** A field failed validation; `message` says which, never echoing the value. */
  | { ok: false; reason: 'invalid'; message: string }
  | { ok: false; reason: 'duplicate'; message: string }

export type ApiKeyStoreResult<T> = { ok: true; value: T } | ApiKeyStoreFailure

export type ApiKeySaveResult = { ok: true; entry: ApiKeyEntry } | ApiKeyStoreFailure

export type ApiKeyRevealResult =
  | { ok: true; value: string; note: string }
  | { ok: false; reason: 'auth-failed' | 'not-found' | 'unavailable' }

// ── Settings IPC ─────────────────────────────────────────────────────────────

export type ApiKeyCopyResult =
  | { ok: true }
  | { ok: false; reason: 'auth-failed' | 'not-found' | 'unavailable' }
export type ApiKeyDeleteResult = { ok: true } | { ok: false; reason: 'not-found' | 'unavailable' }
/** A save that changes where the key may go or who may use it asks the owner first. */
export type ApiKeyEditResult = ApiKeySaveResult | { ok: false; reason: 'auth-failed' }

// ── Audit ────────────────────────────────────────────────────────────────────

export type ApiKeyAuditAction = 'key-http' | 'key-env'
export type ApiKeyEnvLaunch = 'bot-launch' | 'keys-run'

/**
 * One line per request sent with a key (`key-http`): from `orca http --key`, or through the gateway
 * under a grant, which then names its `launch` and `program`. One per key per grant a bot launch or
 * `keys run` makes (`key-env`). A use that goes ahead first leaves a `started` line, on disk before
 * the key is read or granted. Host and method only: never the path, its query values, a header or
 * the key.
 */
export type ApiKeyAuditRecord = {
  at: number
  entryId: string | null
  keyName: string
  caller: BrowserPasswordAgentAuditCaller
  action: ApiKeyAuditAction
  approval: BrowserPasswordAgentAuditApproval
  /** key-http only. */
  host?: string
  method?: string
  /** key-env, and key-http sent through that launch's grant. */
  launch?: ApiKeyEnvLaunch
  /** From `keys run`: the program's base name, never its arguments. */
  program?: string
  /** Set on both lines of a use that went ahead: `started`, written before it, and its result. */
  useId?: string
  /**
   * The status the caller got, `granted` for a launch's grant, `error` when the call threw, or
   * `started`: the key was about to be used and no result was recorded after (Orca quit, or that
   * write failed).
   */
  result: string
}
