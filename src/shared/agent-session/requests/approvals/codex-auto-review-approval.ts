import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { CODEX_AUTO_REVIEW_COMPLETED_FRAME } from './codex-auto-review-denial'

export const CODEX_AUTO_APPROVAL_NOTICE = 'Codex approved this action.'

export type CodexAutoApprovalDetails = {
  reviewId: string
  rationale?: string
  riskLevel?: string
  userAuthorization?: string
}

type CodexAutoApproval = CodexAutoApprovalDetails & {
  threadId: string
  turnId: string
  targetItemId: string
}

export function codexAutoReviewWasApproved(payload: unknown): boolean {
  return isRecord(payload) && isRecord(payload.review) && payload.review.status === 'approved'
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** The structured notification can identify a tool. Legacy guardian warnings carry only prose. */
export function readCodexAutoApproval(payload: unknown): CodexAutoApproval | null {
  if (!isRecord(payload) || !isRecord(payload.review) || payload.review.status !== 'approved') {
    return null
  }
  const threadId = text(payload.threadId)
  const turnId = text(payload.turnId)
  const targetItemId = text(payload.targetItemId)
  const reviewId = text(payload.reviewId)
  if (!threadId || !turnId || !targetItemId || !reviewId) {
    return null
  }
  const rationale = text(payload.review.rationale)
  const riskLevel = text(payload.review.riskLevel)
  const userAuthorization = text(payload.review.userAuthorization)
  return {
    threadId,
    turnId,
    targetItemId,
    reviewId,
    ...(rationale ? { rationale: sliceAtCodeUnitLimit(rationale, 4_000) } : {}),
    ...(riskLevel ? { riskLevel: sliceAtCodeUnitLimit(riskLevel, 40) } : {}),
    ...(userAuthorization ? { userAuthorization: sliceAtCodeUnitLimit(userAuthorization, 40) } : {})
  }
}

export function readCodexAutoApprovalFrame(
  frame:
    | { provider: string; kind: string; payload: { head: string; truncated: boolean } }
    | undefined
): CodexAutoApproval | null {
  if (
    frame?.provider !== 'codex' ||
    frame.kind !== CODEX_AUTO_REVIEW_COMPLETED_FRAME ||
    frame.payload.truncated
  ) {
    return null
  }
  try {
    return readCodexAutoApproval(JSON.parse(frame.payload.head))
  } catch {
    return null
  }
}

export function isLegacyCodexAutoApproval(
  frame: { provider: string; kind: string } | undefined,
  message: string
): boolean {
  return (
    frame?.provider === 'codex' &&
    frame.kind === 'notification:guardianWarning' &&
    message.startsWith('Automatic approval review approved (')
  )
}
