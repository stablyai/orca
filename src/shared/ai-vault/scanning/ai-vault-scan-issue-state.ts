import type { AiVaultScanIssue } from '../contracts/ai-vault-types'

/** Desktop and mobile History classify the same listSessions reply. */
type AiVaultScanIssueView = {
  sessions: readonly unknown[]
  issues: readonly AiVaultScanIssue[]
} | null

export function blockingAiVaultScanIssue(result: AiVaultScanIssueView): AiVaultScanIssue | null {
  if (!result || result.sessions.length > 0) {
    return null
  }
  return result.issues.find((issue) => issue.kind === 'host') ?? null
}

/** Stable identity for deduplicating and dismissing user-visible scan notices per host and severity. */
export function aiVaultScanNoticeKey(issue: AiVaultScanIssue): string {
  return `${issue.executionHostId ?? 'local'}:${issue.kind ?? 'notice'}:${issue.message}`
}

// Host/scope failures need their own rows: one unreachable host or locked database can hide many transcripts.
export function aiVaultScanNoticeIssues(result: AiVaultScanIssueView): AiVaultScanIssue[] {
  if (!result) {
    return []
  }
  const blocking = blockingAiVaultScanIssue(result)
  const seen = new Set<string>(blocking ? [aiVaultScanNoticeKey(blocking)] : [])
  const notices: AiVaultScanIssue[] = []
  for (const issue of result.issues) {
    if (!issue.kind || issue === blocking) {
      continue
    }
    const key = aiVaultScanNoticeKey(issue)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    notices.push(issue)
  }
  return notices
}

// Include message identity: one host may report multiple notices for the same path.
export function aiVaultScanIssueKey(issue: AiVaultScanIssue): string {
  return `${issue.executionHostId ?? 'local'}:${issue.kind}:${issue.agent}:${issue.path}:${issue.message}`
}

/** Only kind-less issues are individual transcripts the scan skipped. */
export function skippedAiVaultTranscriptIssues(result: AiVaultScanIssueView): AiVaultScanIssue[] {
  return result ? result.issues.filter((issue) => !issue.kind) : []
}
