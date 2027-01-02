import { ZCODE_UNSUPPORTED_RULES } from '../rate-limits/zcode-plan-diagnostic'
import type { RateLimitKnownError } from './rate-limit-user-facing-error-types'

// Why: hosts send these provider sentences verbatim.
// Every regex is anchored with one unbounded group per slot, so matching stays linear in the message length.
export const KNOWN_RATE_LIMIT_ERRORS_C: RateLimitKnownError[] = [
  {
    test: 'Codex usage is temporarily rate limited.',
    key: 'auto.lib.rateLimits.errors.codexTemporarilyRateLimited',
    fallback: 'Codex usage is temporarily rate limited.'
  },
  {
    test: 'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.',
    key: 'auto.lib.rateLimits.errors.copilotNoLocalSignIn',
    fallback:
      'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.'
  },
  {
    test: /^No GitHub Copilot CLI sign-in found in WSL \((.+)\) — run `copilot login` there\.$/,
    key: 'auto.lib.rateLimits.errors.copilotNoWslSignIn',
    fallback:
      'No GitHub Copilot CLI sign-in found in WSL ({{distro}}) — run `copilot login` there.',
    vars: (m) => ({ distro: m[1] ?? '' })
  },
  {
    test: 'Unexpected response from GitHub Copilot usage API.',
    key: 'auto.lib.rateLimits.errors.copilotUnexpectedUsageResponse',
    fallback: 'Unexpected response from GitHub Copilot usage API.'
  },
  {
    test: 'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.',
    key: 'auto.lib.rateLimits.errors.copilotCreditsNotReadYet',
    fallback:
      'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.'
  },
  {
    test: "Showing Copilot CLI's cached usage. Sign in with `gh auth login` to refresh.",
    key: 'auto.lib.rateLimits.errors.copilotCachedGhSignedOut',
    fallback: "Showing Copilot CLI's cached usage. Sign in with `gh auth login` to refresh."
  },
  {
    test: "Showing Copilot CLI's cached usage. Install GitHub CLI and sign in to refresh.",
    key: 'auto.lib.rateLimits.errors.copilotCachedGhMissing',
    fallback: "Showing Copilot CLI's cached usage. Install GitHub CLI and sign in to refresh."
  },
  {
    test: /^Showing Copilot CLI's cached usage for @(\S+)\. GitHub CLI is signed in as @(\S+)\.$/,
    key: 'auto.lib.rateLimits.errors.copilotCachedGhMismatch',
    fallback:
      "Showing Copilot CLI's cached usage for @{{copilotLogin}}. GitHub CLI is signed in as @{{ghLogin}}.",
    vars: (m) => ({ copilotLogin: m[1] ?? '', ghLogin: m[2] ?? '' })
  },
  {
    test: "GitHub CLI could not refresh Copilot CLI's cached usage.",
    key: 'auto.lib.rateLimits.errors.copilotCachedRefreshFailed',
    fallback: "GitHub CLI could not refresh Copilot CLI's cached usage."
  },
  {
    test: /^Showing Copilot CLI's cached usage from WSL \((.+)\)\. Sign in the Windows GitHub CLI as @(\S+) to refresh\.$/,
    key: 'auto.lib.rateLimits.errors.copilotCachedWslGhSetup',
    fallback:
      "Showing Copilot CLI's cached usage from WSL ({{distro}}). Sign in the Windows GitHub CLI as @{{login}} to refresh.",
    vars: (m) => ({ distro: m[1] ?? '', login: m[2] ?? '' })
  },
  {
    test: 'Grok usage refresh was cancelled.',
    key: 'auto.lib.rateLimits.errors.grokRefreshCancelled',
    fallback: 'Grok usage refresh was cancelled.'
  },
  {
    test: 'Grok CLI capability check failed',
    key: 'auto.lib.rateLimits.errors.grokCapabilityCheckFailed',
    fallback: 'Grok CLI capability check failed'
  },
  {
    test: 'Grok usage request timed out',
    key: 'auto.lib.rateLimits.errors.grokUsageTimedOut',
    fallback: 'Grok usage request timed out'
  },
  {
    test: 'Grok usage response could not be parsed',
    key: 'auto.lib.rateLimits.errors.grokUsageUnparseable',
    fallback: 'Grok usage response could not be parsed'
  },
  {
    test: 'Muse usage is unavailable. Muse is signed in with an API key, not a subscription.',
    key: 'auto.lib.rateLimits.errors.museApiKeySignIn',
    fallback: 'Muse usage is unavailable. Muse is signed in with an API key, not a subscription.'
  },
  {
    test: 'Muse usage is unavailable. This account has no Muse subscription allowance.',
    key: 'auto.lib.rateLimits.errors.museNoAllowance',
    fallback: 'Muse usage is unavailable. This account has no Muse subscription allowance.'
  },
  {
    test: 'Muse usage is unavailable. Muse did not report a subscription allowance.',
    key: 'auto.lib.rateLimits.errors.museAllowanceNotReported',
    fallback: 'Muse usage is unavailable. Muse did not report a subscription allowance.'
  },
  {
    test: 'Muse has not reported usage in this window yet. Usage appears after you next use Muse.',
    key: 'auto.lib.rateLimits.errors.museUsageNotReported',
    fallback:
      'Muse has not reported usage in this window yet. Usage appears after you next use Muse.'
  },
  {
    test: /^OpenCode Go usage request failed \((\d+)\)$/,
    key: 'auto.lib.rateLimits.errors.opencodeGoFailedStatus',
    fallback: 'OpenCode Go usage request failed ({{status}})',
    vars: (m) => ({ status: m[1] ?? '' })
  },
  {
    test: 'OpenCode Go usage request failed (network error)',
    key: 'auto.lib.rateLimits.errors.opencodeGoFailedNetwork',
    fallback: 'OpenCode Go usage request failed (network error)'
  },
  // Why: the host names only the thrown error's class (e.g. TypeError), never its message.
  {
    test: /^OpenCode Go usage request failed \(([A-Za-z]+)\)$/,
    key: 'auto.lib.rateLimits.errors.opencodeGoFailedErrorName',
    fallback: 'OpenCode Go usage request failed ({{errorName}})',
    vars: (m) => ({ errorName: m[1] ?? '' })
  },
  {
    test: 'Could not parse OpenCode Go usage response',
    key: 'auto.lib.rateLimits.errors.opencodeGoUnparseable',
    fallback: 'Could not parse OpenCode Go usage response'
  },
  {
    test: 'This OpenCode account has no OpenCode Go subscription. Subscribe at opencode.ai to see Go usage.',
    key: 'auto.lib.rateLimits.errors.opencodeGoNoSubscription',
    fallback:
      'This OpenCode account has no OpenCode Go subscription. Subscribe at opencode.ai to see Go usage.'
  },
  {
    test: 'OpenCode Console rejected the saved sign-in. Open OpenCode and run /connect, or add an OpenCode Go key in Settings.',
    key: 'auto.lib.rateLimits.errors.opencodeConsoleSignInRejected',
    fallback:
      'OpenCode Console rejected the saved sign-in. Open OpenCode and run /connect, or add an OpenCode Go key in Settings.'
  },
  {
    test: 'The OpenCode Go API key was rejected. Run /connect in OpenCode, or replace the key in Settings.',
    key: 'auto.lib.rateLimits.errors.opencodeGoApiKeyRejected',
    fallback:
      'The OpenCode Go API key was rejected. Run /connect in OpenCode, or replace the key in Settings.'
  },
  {
    test: 'OpenCode Go usage request cancelled',
    key: 'auto.lib.rateLimits.errors.opencodeGoCancelled',
    fallback: 'OpenCode Go usage request cancelled'
  },
  {
    test: 'No OpenCode Go API key or session cookie configured',
    key: 'auto.lib.rateLimits.errors.opencodeGoNoCredentials',
    fallback: 'No OpenCode Go API key or session cookie configured'
  },
  {
    test: "Could not read OpenCode's credential database, so OPENCODE_API_KEY was not used; it may be a Zen key. Add your OpenCode Go key in Settings, or retry.",
    key: 'auto.lib.rateLimits.errors.opencodeCredentialDatabaseUnreadable',
    fallback:
      "Could not read OpenCode's credential database, so OPENCODE_API_KEY was not used; it may be a Zen key. Add your OpenCode Go key in Settings, or retry."
  },
  {
    test: 'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.',
    key: 'auto.lib.rateLimits.errors.antigravityRateLimited',
    fallback:
      'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.'
  },
  {
    test: 'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.',
    key: 'auto.lib.rateLimits.errors.antigravityNotEntitled',
    fallback:
      'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.'
  },
  {
    test: 'Antigravity usage is not available right now. The Antigravity API returned a server error.',
    key: 'auto.lib.rateLimits.errors.antigravityServerError',
    fallback:
      'Antigravity usage is not available right now. The Antigravity API returned a server error.'
  },
  {
    test: 'Antigravity usage is not available. This version of the Antigravity CLI answers `/usage` as a prompt instead of a command, so Orca stopped asking rather than spend quota on it. Update `agy` and restart Orca.',
    key: 'auto.lib.rateLimits.errors.antigravityUsageCommandUnsupported',
    fallback:
      'Antigravity usage is not available. This version of the Antigravity CLI answers `/usage` as a prompt instead of a command, so Orca stopped asking rather than spend quota on it. Update `agy` and restart Orca.'
  },
  {
    test: /^Antigravity usage is not available\. The Antigravity CLI could not be started: (.+)\.$/,
    key: 'auto.lib.rateLimits.errors.antigravityCliStartFailed',
    fallback:
      'Antigravity usage is not available. The Antigravity CLI could not be started: {{error}}.',
    vars: (m) => ({ error: m[1] ?? '' })
  },
  {
    test: 'Antigravity usage is not available. The OS system proxy uses a protocol (SOCKS4/QUIC) that `agy` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.',
    key: 'auto.lib.rateLimits.errors.antigravityUnsupportedSystemProxy',
    fallback:
      'Antigravity usage is not available. The OS system proxy uses a protocol (SOCKS4/QUIC) that `agy` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.'
  },
  {
    test: 'Antigravity usage is not available. The OS PAC proxy routes Antigravity’s quota and OAuth endpoints through different proxies, which `agy` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.',
    key: 'auto.lib.rateLimits.errors.antigravityConflictingSystemProxy',
    fallback:
      'Antigravity usage is not available. The OS PAC proxy routes Antigravity’s quota and OAuth endpoints through different proxies, which `agy` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.'
  },
  {
    test: 'Antigravity usage is not available. The network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.',
    key: 'auto.lib.rateLimits.errors.antigravityProxyAuthRequired',
    fallback:
      'Antigravity usage is not available. The network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.'
  },
  {
    test: 'Antigravity usage is not available. The CLI could not read this account’s quota.',
    key: 'auto.lib.rateLimits.errors.antigravityQuotaUnreadable',
    fallback: 'Antigravity usage is not available. The CLI could not read this account’s quota.'
  },
  {
    test: /^Antigravity usage is not available\. agy reported: (.+)$/,
    key: 'auto.lib.rateLimits.errors.antigravityAgyReported',
    fallback: 'Antigravity usage is not available. agy reported: {{detail}}',
    vars: (m) => ({ detail: m[1] ?? '' })
  },
  {
    test: /^Antigravity usage is not available\. agy reported \(exit (-?\d+)\): (.+)$/,
    key: 'auto.lib.rateLimits.errors.antigravityAgyReportedExit',
    fallback: 'Antigravity usage is not available. agy reported (exit {{code}}): {{detail}}',
    vars: (m) => ({ code: m[1] ?? '', detail: m[2] ?? '' })
  },
  {
    test: 'Antigravity usage is not available. The Antigravity CLI did not report a quota.',
    key: 'auto.lib.rateLimits.errors.antigravityNoQuotaReported',
    fallback: 'Antigravity usage is not available. The Antigravity CLI did not report a quota.'
  },
  {
    test: /^Antigravity usage is not available\. The Antigravity CLI did not report a quota \(exit (-?\d+)\)\.$/,
    key: 'auto.lib.rateLimits.errors.antigravityNoQuotaReportedExit',
    fallback:
      'Antigravity usage is not available. The Antigravity CLI did not report a quota (exit {{code}}).',
    vars: (m) => ({ code: m[1] ?? '' })
  },
  {
    test: 'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.',
    key: 'auto.lib.rateLimits.errors.antigravitySignedOut',
    fallback:
      'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'
  },
  {
    test: 'Antigravity usage is not available. Orca could not confirm which account it belongs to. Refresh usage to try again.',
    key: 'auto.lib.rateLimits.errors.antigravityAccountUnconfirmed',
    fallback:
      'Antigravity usage is not available. Orca could not confirm which account it belongs to. Refresh usage to try again.'
  },
  {
    test: 'Antigravity usage refresh was cancelled.',
    key: 'auto.lib.rateLimits.errors.antigravityRefreshCancelled',
    fallback: 'Antigravity usage refresh was cancelled.'
  },
  {
    test: /^Antigravity usage needs agy ([^\s)]+) or newer \(found ([^)]+)\)\. Update the agy CLI to show quota in the status bar\.$/,
    key: 'auto.lib.rateLimits.errors.antigravityCliTooOld',
    fallback:
      'Antigravity usage needs agy {{minVersion}} or newer (found {{detectedVersion}}). Update the agy CLI to show quota in the status bar.',
    vars: (m) => ({ minVersion: m[1] ?? '', detectedVersion: m[2] ?? '' })
  },
  {
    test: /^Antigravity usage is unavailable because the agy CLI version could not be read\. Update agy to ([^\s]+) or newer\.$/,
    key: 'auto.lib.rateLimits.errors.antigravityCliVersionUnreadable',
    fallback:
      'Antigravity usage is unavailable because the agy CLI version could not be read. Update agy to {{minVersion}} or newer.',
    vars: (m) => ({ minVersion: m[1] ?? '' })
  },
  {
    test: /^Antigravity usage needs agy ([^\s)]+) or newer for the active unified session \(found ([^)]+)\)\. Run `agy update` to show accurate quota\.$/,
    key: 'auto.lib.rateLimits.errors.antigravityUnifiedSessionCliTooOld',
    fallback:
      'Antigravity usage needs agy {{minVersion}} or newer for the active unified session (found {{detectedVersion}}). Run `agy update` to show accurate quota.',
    vars: (m) => ({ minVersion: m[1] ?? '', detectedVersion: m[2] ?? '' })
  },
  {
    test: 'Antigravity usage could not check the system keyring in time. Try refreshing usage again.',
    key: 'auto.lib.rateLimits.errors.antigravityKeyringProbeTimedOut',
    fallback:
      'Antigravity usage could not check the system keyring in time. Try refreshing usage again.'
  },
  {
    test: ZCODE_UNSUPPORTED_RULES,
    key: 'auto.lib.rateLimits.errors.zcodeUnsupportedRules',
    fallback: 'Custom rules in ZCode keep Orca from reading your plan. Save the plan API key below.'
  },
  {
    test: 'ZCode Coding Plan account changed during refresh',
    key: 'auto.lib.rateLimits.errors.zcodeAccountChanged',
    fallback: 'ZCode Coding Plan account changed during refresh'
  }
]
