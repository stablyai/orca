import type { RateLimitKnownError } from './rate-limit-user-facing-error-types'

const KEY_PREFIX = 'auto.lib.rateLimits.errors.'

function exact(key: string, text: string): RateLimitKnownError {
  return { test: text, key: `${KEY_PREFIX}${key}`, fallback: text }
}

function pattern(
  key: string,
  test: RegExp,
  fallback: string,
  vars: (match: RegExpMatchArray) => Record<string, string>
): RateLimitKnownError {
  return { test, key: `${KEY_PREFIX}${key}`, fallback, vars }
}

// Why: hosts send these provider sentences verbatim; rate-limit-provider-error-catalog.test.ts pins each one.
// Every regex is anchored with one unbounded group per slot, so matching stays linear in the message length.
export const KNOWN_RATE_LIMIT_ERRORS_C: RateLimitKnownError[] = [
  exact('codexTemporarilyRateLimited', 'Codex usage is temporarily rate limited.'),
  exact(
    'copilotNoLocalSignIn',
    'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.'
  ),
  pattern(
    'copilotNoWslSignIn',
    /^No GitHub Copilot CLI sign-in found in WSL \((.+)\) — run `copilot login` there\.$/,
    'No GitHub Copilot CLI sign-in found in WSL ({{distro}}) — run `copilot login` there.',
    (m) => ({ distro: m[1] ?? '' })
  ),
  exact('copilotUnexpectedUsageResponse', 'Unexpected response from GitHub Copilot usage API.'),
  exact(
    'copilotCreditsNotReadYet',
    'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.'
  ),
  exact('grokRefreshCancelled', 'Grok usage refresh was cancelled.'),
  exact('grokCapabilityCheckFailed', 'Grok CLI capability check failed'),
  exact('grokUsageTimedOut', 'Grok usage request timed out'),
  exact('grokUsageUnparseable', 'Grok usage response could not be parsed'),
  exact(
    'museApiKeySignIn',
    'Muse usage is unavailable. Muse is signed in with an API key, not a subscription.'
  ),
  exact(
    'museNoAllowance',
    'Muse usage is unavailable. This account has no Muse subscription allowance.'
  ),
  exact(
    'museAllowanceNotReported',
    'Muse usage is unavailable. Muse did not report a subscription allowance.'
  ),
  pattern(
    'opencodeGoFailedStatus',
    /^OpenCode Go usage request failed \((\d+)\)$/,
    'OpenCode Go usage request failed ({{status}})',
    (m) => ({ status: m[1] ?? '' })
  ),
  exact('opencodeGoFailedNetwork', 'OpenCode Go usage request failed (network error)'),
  // Why: the host names only the thrown error's class (e.g. TypeError), never its message.
  pattern(
    'opencodeGoFailedErrorName',
    /^OpenCode Go usage request failed \(([A-Za-z]+)\)$/,
    'OpenCode Go usage request failed ({{errorName}})',
    (m) => ({ errorName: m[1] ?? '' })
  ),
  exact('opencodeGoUnparseable', 'Could not parse OpenCode Go usage response'),
  exact(
    'opencodeGoNoSubscription',
    'This OpenCode account has no OpenCode Go subscription. Subscribe at opencode.ai to see Go usage.'
  ),
  exact(
    'opencodeConsoleSignInRejected',
    'OpenCode Console rejected the saved sign-in. Open OpenCode and run /connect, or add an OpenCode Go key in Settings.'
  ),
  exact(
    'opencodeGoApiKeyRejected',
    'The OpenCode Go API key was rejected. Run /connect in OpenCode, or replace the key in Settings.'
  ),
  exact('opencodeGoCancelled', 'OpenCode Go usage request cancelled'),
  exact('opencodeGoNoCredentials', 'No OpenCode Go API key or session cookie configured'),
  exact(
    'opencodeCredentialDatabaseUnreadable',
    "Could not read OpenCode's credential database, so OPENCODE_API_KEY was not used; it may be a Zen key. Add your OpenCode Go key in Settings, or retry."
  ),
  exact(
    'antigravityRateLimited',
    'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.'
  ),
  exact(
    'antigravityNotEntitled',
    'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.'
  ),
  exact(
    'antigravityServerError',
    'Antigravity usage is not available right now. The Antigravity API returned a server error.'
  ),
  exact(
    'antigravityUsageCommandUnsupported',
    'Antigravity usage is not available. This version of the Antigravity CLI answers `/usage` as a prompt instead of a command, so Orca stopped asking rather than spend quota on it. Update `agy` and restart Orca.'
  ),
  pattern(
    'antigravityCliStartFailed',
    /^Antigravity usage is not available\. The Antigravity CLI could not be started: (.+)\.$/,
    'Antigravity usage is not available. The Antigravity CLI could not be started: {{error}}.',
    (m) => ({ error: m[1] ?? '' })
  ),
  exact(
    'antigravityUnsupportedSystemProxy',
    'Antigravity usage is not available. The OS system proxy uses a protocol (SOCKS4/QUIC) that `agy` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.'
  ),
  exact(
    'antigravityConflictingSystemProxy',
    'Antigravity usage is not available. The OS PAC proxy routes Antigravity’s quota and OAuth endpoints through different proxies, which `agy` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.'
  ),
  exact(
    'antigravityProxyAuthRequired',
    'Antigravity usage is not available. The network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.'
  ),
  exact(
    'antigravityQuotaUnreadable',
    'Antigravity usage is not available. The CLI could not read this account’s quota.'
  ),
  pattern(
    'antigravityAgyReported',
    /^Antigravity usage is not available\. agy reported: (.+)$/,
    'Antigravity usage is not available. agy reported: {{detail}}',
    (m) => ({ detail: m[1] ?? '' })
  ),
  pattern(
    'antigravityAgyReportedExit',
    /^Antigravity usage is not available\. agy reported \(exit (-?\d+)\): (.+)$/,
    'Antigravity usage is not available. agy reported (exit {{code}}): {{detail}}',
    (m) => ({ code: m[1] ?? '', detail: m[2] ?? '' })
  ),
  exact(
    'antigravityNoQuotaReported',
    'Antigravity usage is not available. The Antigravity CLI did not report a quota.'
  ),
  pattern(
    'antigravityNoQuotaReportedExit',
    /^Antigravity usage is not available\. The Antigravity CLI did not report a quota \(exit (-?\d+)\)\.$/,
    'Antigravity usage is not available. The Antigravity CLI did not report a quota (exit {{code}}).',
    (m) => ({ code: m[1] ?? '' })
  ),
  exact(
    'antigravitySignedOut',
    'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'
  ),
  exact('antigravityRefreshCancelled', 'Antigravity usage refresh was cancelled.'),
  exact('zcodeAccountChanged', 'ZCode Coding Plan account changed during refresh')
]
