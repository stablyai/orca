export type RateLimitWindow = {
  /** Percentage of the window consumed (0–100). */
  usedPercent: number
  /** Window duration in minutes: 300 (5h) or 10080 (7d). */
  windowMinutes: number
  /** Unix ms timestamp when the window resets, if known. */
  resetsAt: number | null
  /** Human-readable reset description, e.g. "2:30 PM" or "Thu". */
  resetDescription: string | null
}

export type ProviderRateLimitStatus = 'idle' | 'fetching' | 'ok' | 'error' | 'unavailable'

type ExtraUsageBalanceBase = {
  enabled: boolean
  disabledReason: string | null
  resetsAt: number | null
}

type CurrencyExtraUsageBalance = ExtraUsageBalanceBase & {
  unit: 'currency'
  /** Null when the current balance is unavailable. */
  balance: number | null
  currencyCode: string
  spent: number | null
  spendLimit: number | null
  spentPercent: number | null
}

type CreditExtraUsageBalance = ExtraUsageBalanceBase & {
  unit: 'credits'
  balance: number
  unlimited: boolean
}

// Discriminate currency/credit balances so consumers cannot invent inappropriate currency or spend-limit fields.
export type ExtraUsageBalance = CurrencyExtraUsageBalance | CreditExtraUsageBalance

export type PrepaidBalanceEntry = {
  currencyCode: string
  total: number
  granted: number
  toppedUp: number
}

/** Prepaid monetary account balance returned by pay-as-you-go API providers (e.g. DeepSeek). */
export type PrepaidAccountBalance = {
  available: boolean
  entries: PrepaidBalanceEntry[]
}

export type RateLimitBucket = RateLimitWindow & {
  /** Stable provider bucket id when reported (e.g. Antigravity gemini-weekly, 3p-5h). */
  id?: string
  name: string
  /** Named quota pool shared by sibling models (e.g. Antigravity model groups). */
  group?: string
  /** Window label reported by the provider when the duration is unknown. */
  windowName?: string
}

export type UsageRateLimitSource = 'oauth' | 'cli' | 'web' | 'live-session'

export type UsageRateLimitFailureKind =
  | 'missing-credentials'
  | 'stale-token'
  | 'refreshable-credentials-without-token'
  | 'delegated-refresh-required'
  | 'deferred-by-live-session'
  | 'keychain-unavailable'
  /** Cursor on a Mac: nobody let Orca read Cursor's Keychain entry yet; a person's refresh asks. */
  | 'keychain-permission-needed'
  | 'missing-scope'
  /** The account is authenticated but not entitled to the product being polled. */
  | 'no-subscription'
  | 'network'
  | 'server'
  | 'parse'
  | 'rate-limited'
  | 'cli-unavailable'
  | 'usage-unavailable'
  /** Muse: signed in, but nothing was used in the current window, so there is no reading. */
  | 'usage-not-reported'
  | 'unknown'

/** Renderer-only: why a provider set up on this device shows no usage under the owning host. */
export type OwnerNotSetUpPlaceholder =
  | { kind: 'not-configured'; ownerLabel: string; signInSavedHereOnly: boolean }
  /** Hosts before API-key detection report Claude on API-key billing and with no login alike. */
  | { kind: 'claude-unknown'; ownerLabel: string }

/** The account and runtime slot whose credentials a reading used; a null id is System default. */
export type UsageReadingAccount = {
  accountId: string | null
  runtime: 'host' | 'wsl'
  wslDistro: string | null
}

export type UsageRateLimitMetadata = {
  source?: UsageRateLimitSource
  attemptedSources?: UsageRateLimitSource[]
  failureKind?: UsageRateLimitFailureKind
  /** Copilot: an ok CLI-cache reading that refreshes only once `gh` is set up; not a failure. Older hosts omit it. */
  refreshNeedsGhSetup?: boolean
  credentialSource?: string
  authProvenance?: string
  /** Grok: the login behind a reading or an expired sign-in, only compared and never shown. Older hosts omit it. */
  loginIdentity?: string
  grokPlanRefused?: true
  lastSuccessfulSource?: UsageRateLimitSource
  /** Unix ms timestamp before which usage refetches should not be attempted (from HTTP Retry-After). */
  retryAtMs?: number
  /** Renderer-only: the remote host that owns this usage cannot vouch for it. Hosts never set it. */
  unverifiableOwner?: boolean
  /** Renderer-only: set up on this device but not on the remote host that owns usage. Hosts never set it. */
  ownerNotSetUp?: OwnerNotSetUpPlaceholder
  /** Claude/Codex: set only on a successful reading of one account slot; older hosts omit it. */
  readingAccount?: UsageReadingAccount
  /** Claude/Codex: the slot this fetch tried, so a failure names its account like a success does. */
  attemptedAccount?: UsageReadingAccount
  /** Codex: the managed login this auth rejection actually came from. */
  authFailureAccount?: UsageReadingAccount & { accountId: string }
  /** Antigravity: the active login that produced this reading, when known without prompting. */
  account?: { id: string | null; email: string | null }
  /** True when signed in with a session whose usage endpoint is not yet supported (e.g. Grok Build 2.0). */
  unsupportedUsage?: boolean
  /** When this login was last seen signed out, kept through later non-sign-in failures; not shown. */
  signedOutAt?: number
  /** Claude: when the plan was refused, on a reading that only repeats that answer; not shown. */
  planRefusedAt?: number
  /** Claude/Codex/Muse: this login bills an API key or custom endpoint, so it has no plan windows. */
  apiKeyBilling?: true
  /** Radius: plan credits keep working on pay-as-you-go once a budget or the plan runs out. */
  radiusPlanOverflow?: boolean
  /** Antigravity: chats on this host sign in with this, so they bill Google Cloud per use; the
   *  reading then carries no plan windows. Older hosts omit it. */
  chatBilledMethod?: AntigravityChatBilledMethod
  /** Reconstructed from persisted readings on startup; never proves room until freshly read. */
  hydrated?: true
}

export type AntigravityChatBilledMethod = 'gemini-api-key' | 'agent-platform'

/** Today's local usage for an API-key-billed reading; costUsd is null when nothing was priced. */
export type ProviderApiSpend = {
  /** Local calendar day (YYYY-MM-DD) on the host that read the logs. */
  day: string
  costUsd: number | null
  /** Some of today's usage has no list price, so costUsd is a lower bound. */
  partlyUnpriced: boolean
  tokens: number
  /** False when the agent's logs carry no prices at all (Muse). */
  pricesKnown: boolean
}

export type ProviderRateLimits = {
  provider:
    | 'claude'
    | 'codex'
    | 'gemini'
    | 'opencode-go'
    | 'kimi'
    | 'minimax'
    | 'grok'
    | 'antigravity'
    | 'cursor'
    | 'copilot'
    | 'zcode'
    | 'muse'
    | 'deepseek'
    | 'mistral-vibe'
    | 'radius'
  /** 5-hour session window, null if not available. */
  session: RateLimitWindow | null
  /** 7-day weekly window, null if not available. */
  weekly: RateLimitWindow | null
  /** Claude Fable 7-day weekly window, null if not available. */
  fableWeekly?: RateLimitWindow | null
  /** 30-day monthly window (OpenCode Go, Grok unified billing, Cursor plan pools), null if not available. */
  monthly?: RateLimitWindow | null
  /** Overage / pay-as-you-go balance the plan spends into once its windows cap. */
  extraUsage?: ExtraUsageBalance | null
  /** Prepaid monetary account balance for providers without percentage windows (DeepSeek). */
  prepaidBalance?: PrepaidAccountBalance | null
  /** Named per-model buckets (Gemini models, Cursor plan pools). */
  buckets?: RateLimitBucket[]
  /** Available earned rate-limit reset credits (Codex). */
  rateLimitResetCredits?: {
    availableCount: number
    /** Total earned reset credits, including spent or expired credits, if reported. */
    totalEarnedCount?: number
    /** Unix ms timestamp for the next available reset credit expiry, if reported. */
    nextExpiresAt?: number | null
    credits?: {
      status: string
      expiresAt: number | null
      grantedAt: number | null
    }[]
  } | null
  /** Subscription plan tier for the active account (Codex `plan_type`, e.g. "plus"). */
  planType?: string | null
  /** Unix ms timestamp of the last successful data update. */
  updatedAt: number
  /** Human-readable error message; an 'ok' reading sets it only when it is a cached copy that could not refresh. */
  error: string | null
  status: ProviderRateLimitStatus
  usageMetadata?: UsageRateLimitMetadata
  /** Today's estimated spend from local logs; set only on API-key-billed readings while usage tracking is on. */
  apiSpend?: ProviderApiSpend | null
}

export type CodexRateLimitResetOutcome = 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed'

export type CodexRateLimitResetResult = {
  outcome: CodexRateLimitResetOutcome
  state: RateLimitState
}

/** A null outcome means the shown account or offer was no longer current, so nothing was spent. */
export type ShownCodexResetResult = {
  outcome: CodexRateLimitResetOutcome | null
  state: RateLimitState
}

export type RateLimitRuntimeTarget = {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
}

export type InactiveAccountUsage = {
  accountId: string
  rateLimits: ProviderRateLimits | null
  updatedAt: number
  isFetching: boolean
}

/** One saved Antigravity account and its last-known cached quota reading on the active runtime target. */
export type AntigravityAccountUsage = {
  accountId: string
  email: string | null
  /** The name the user gave this account; the email stays its sign-in identity. */
  displayName?: string
  active: boolean
  /** True when Orca selected this account for launches (even if a running agy temporarily wrote another login). */
  selected?: boolean
  rateLimits: ProviderRateLimits | null
}

/** Why an inactive Antigravity account has no reading, or that its read is in flight. */
export type InactiveAntigravityReadStatus =
  | 'reading'
  | 'failed'
  | 'sign-in-hold'
  | 'unsupported-sign-in'
  | 'old-agy'
  /** This host never reads inactive accounts (Windows, or a non-host target). */
  | 'not-read'

export type InactiveAntigravityRead = {
  accountId: string
  status: InactiveAntigravityReadStatus
}

export type GrokAccountStatus = {
  signedIn: boolean
  email: string | null
  teamId: string | null
  tokenFresh: boolean
  /** False when signed in via Grok Build 2.0 (`cursor::session`), whose usage endpoint is not yet supported. */
  usageSupported?: boolean
  error: string | null
}

export type CursorAccountStatus = {
  signedIn: boolean
  email: string | null
  displayName: string | null
  /** Which local store the session came from: the OS keychain (macOS Keychain or Linux keyring), the CLI auth file, or Cursor IDE. */
  credentialSource: 'keychain' | 'cli' | 'desktop' | null
  planType: string | null
  tokenFresh: boolean
  error: string | null
  /** macOS: a refresh here may ask to read Cursor's Keychain entry; not a failure. Older hosts omit it. */
  keychainPermissionNeeded?: true
}

export type CopilotAccountStatus = {
  signedIn: boolean
  login: string | null
  host: string | null
  planType: string | null
  /** Where the allowance came from: verified `gh` CLI API, Copilot CLI's local user cache, or config-only login. */
  source: 'gh-cli' | 'cli-cache' | 'config' | null
  /** Set when `gh` is signed into a different GitHub account than Copilot CLI so the UI can warn without showing the wrong quota. */
  mismatchLogin: string | null
  error: string | null
}

export type RateLimitState = {
  claude: ProviderRateLimits | null
  codex: ProviderRateLimits | null
  gemini: ProviderRateLimits | null
  opencodeGo: ProviderRateLimits | null
  kimi: ProviderRateLimits | null
  minimax: ProviderRateLimits | null
  grok: ProviderRateLimits | null
  antigravity: ProviderRateLimits | null
  cursor: ProviderRateLimits | null
  copilot: ProviderRateLimits | null
  zcode: ProviderRateLimits | null
  muse: ProviderRateLimits | null
  deepseek: ProviderRateLimits | null
  mistralVibe: ProviderRateLimits | null
  radius: ProviderRateLimits | null
  /** Cookie is stored outside GlobalSettings; this durable flag keeps MiniMax visible across reloads/snapshot refreshes. */
  minimaxCookieConfigured: boolean
  /** Expose API-key presence only; main retains the secret. Combined with cookie presence, keeps MiniMax visible across reloads. */
  minimaxApiKeyConfigured: boolean
  /** Main resolves settings/env/OpenCode-connect keys but exposes only presence; combine with session cookie for persistent bar visibility. */
  opencodeGoApiKeyConfigured: boolean
  /** True when main finds a Grok CLI session file (~/.grok/auth.json or GROK_HOME). */
  grokAuthConfigured: boolean
  /** Presence of Cursor Keychain/legacy auth/IDE login only; tokens never leave main. */
  cursorAuthConfigured: boolean
  /** Explicit checks can change sign-in status while stale usage keeps its timestamp. */
  cursorStatusRevision?: number
  /** Presence of GitHub Copilot CLI login or verified allowance only; no OAuth tokens are used. */
  copilotAuthConfigured: boolean
  /** Expose GLM Coding Plan key presence only; retain secret in main and keep ZCode visible across reloads/refreshes. */
  zcodePlanApiKeyConfigured?: boolean
  /** Expose DeepSeek API key presence (saved or env) only; retain secret in main and keep DeepSeek visible across reloads. */
  deepseekApiKeyConfigured?: boolean
  /** Pi's auth.json holds a Radius login; exposure is presence only, and the token never leaves main. */
  radiusAuthConfigured?: boolean
  claudeTarget: RateLimitRuntimeTarget
  codexTarget: RateLimitRuntimeTarget
  antigravityTarget?: RateLimitRuntimeTarget
  inactiveClaudeAccounts: InactiveAccountUsage[]
  inactiveCodexAccounts: InactiveAccountUsage[]
  /** Saved Antigravity accounts for `antigravityTarget` with last-known cached readings. */
  antigravityAccounts?: AntigravityAccountUsage[]
  /** Last inactive-read outcome per saved Antigravity account without a reading; absent on older hosts. */
  inactiveAntigravityReads?: InactiveAntigravityRead[]
}

export type RuntimeTargetUsageProvider = 'claude' | 'codex'

/** A reading and the account it was taken for; null is the target's System default. */
export type AttributedProviderUsage = {
  accountId: string | null
  reading: ProviderRateLimits | null
  /** Automatic usage was off when this read began, so only an explicit read could have fetched. */
  automaticUsageOff?: true
  /** Opaque login behind an explicit reading taken while automatic usage was off, or the target's
   *  current one when the caller's kept reading has none yet. */
  login?: string
  /** The target no longer holds the login the caller's kept reading was taken for. */
  heldLoginChanged?: true
}

/** The `login` of each reading the caller keeps while automatic usage is off; null when unknown. */
export type HeldTargetUsageLogins = Partial<Record<RuntimeTargetUsageProvider, string | null>>

/** Providers with no Orca-selected account, so a target's reading is always its System default. */
export type SystemDefaultUsageProvider = 'copilot' | 'grok'

/** Providers a runtime-target read covers. */
export type TargetUsageReadProvider = RuntimeTargetUsageProvider | SystemDefaultUsageProvider

/** One runtime target's selected-account usage; a provider is absent when its account is unknown. */
export type RuntimeTargetUsageRead = Partial<
  Record<TargetUsageReadProvider, AttributedProviderUsage>
>

/** One runtime target's Antigravity reading and saved-account cache; `switched` flags a mid-read login change. */
export type AntigravityTargetUsageRead = {
  reading: ProviderRateLimits | null
  accounts: AntigravityAccountUsage[]
  switched?: true
}
