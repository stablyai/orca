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

/** Muse reports nothing until its first use in a window; any weekly bar kept meanwhile is an earlier reading. */
export function isMuseUsageNotReported(p: UsageFailureSource): boolean {
  return p.provider === 'muse' && p.usageMetadata?.failureKind === 'usage-not-reported'
}

/** The CLI renews its own login on its next run, so the status bar shows calm text, not an alert. */
export function isUsageWaitingForCli(p: UsageFailureSource): boolean {
  return isClaudeUsageWaitingForClaude(p) || isCodexUsageWaitingForCodex(p)
}
