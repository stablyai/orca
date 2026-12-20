// Kept free of copy catalogs so main-process code can import it without bundling localized strings.
type UsageFailureSource = { provider: string; usageMetadata?: { failureKind?: string } }

/** An idle login's access token lapsed, not the login: Claude refreshes it the next time it runs. */
export function isClaudeUsageWaitingForClaude(p: UsageFailureSource): boolean {
  return p.provider === 'claude' && p.usageMetadata?.failureKind === 'stale-token'
}

/** An unselected Codex login's access token lapsed; Codex renews it the next time it runs there. */
export function isCodexUsageWaitingForCodex(p: UsageFailureSource): boolean {
  return p.provider === 'codex' && p.usageMetadata?.failureKind === 'delegated-refresh-required'
}

/** The CLI renews its own login on its next run, so the status bar shows calm text, not an alert. */
export function isUsageWaitingForCli(p: UsageFailureSource): boolean {
  return isClaudeUsageWaitingForClaude(p) || isCodexUsageWaitingForCodex(p)
}

export function getDelegatedCliRefreshProvider(
  p: UsageFailureSource
): 'grok' | 'kimi' | 'kiro' | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  // 같은 오류를 앱에서 처리하는 Claude는 제외한다.
  return p.provider === 'grok' || p.provider === 'kimi' || p.provider === 'kiro' ? p.provider : null
}
