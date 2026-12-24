// Why: Claude labels these "Usage unavailable", "Refreshing sign-in" or "Waiting for Claude session"; none needs the user.
export const CLAUDE_NOTICE_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'cli-unavailable',
  'usage-unavailable',
  'missing-scope',
  'deferred-by-live-session',
  'refreshable-credentials-without-token',
  'delegated-refresh-required'
])
