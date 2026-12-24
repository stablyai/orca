export type CodexHookReviewAction =
  | { action: 'list' }
  | { action: 'trust'; reviewId: string; hookKey: string }

export type CodexHookReviewChange =
  | 'command'
  | 'matcher'
  | 'settings'
  | 'pluginContent'
  | 'definition'
  | 'unknown'

export type CodexHookReviewEntry = {
  key: string
  eventName: string
  sourcePath: string
  pluginId: string | null
  invocation: string
  matcher: string | null
  trustStatus: 'modified' | 'untrusted'
  changes: CodexHookReviewChange[]
}

export type CodexHookReviewResult =
  | { status: 'review'; reviewId: string; incomplete: boolean; hooks: CodexHookReviewEntry[] }
  | { status: 'trusted' | 'stale' | 'unavailable' | 'refused' | 'failed' | 'unconfirmed' }

export type CodexHookReview = (
  sessionId: string,
  operation: CodexHookReviewAction
) => Promise<CodexHookReviewResult>
