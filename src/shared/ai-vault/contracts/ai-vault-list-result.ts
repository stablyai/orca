import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AiVaultScanIssueSchema, AiVaultSessionRowSchema } from './ai-vault-list-rows'
import { AiVaultSessionIndexCheckpointSchema } from './ai-vault-session-index-checkpoint'
import {
  isAiVaultAgent,
  type AiVaultScanIssue,
  type AiVaultSession,
  type AiVaultListResult
} from './ai-vault-types'
import { aiVaultScanIssueText } from '../scanning/ai-vault-scan-issue-copy'

const aiVaultListResultEnvelopeSchema = lazyZodSchema(() =>
  z
    .object({
      sessions: z.array(z.unknown()),
      hiddenRowCount: z.number().int().nonnegative().optional().catch(undefined),
      issues: z.array(z.unknown()),
      scannedAt: z.string(),
      fingerprint: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      unchanged: z.literal(true).optional(),
      sessionDelta: z
        .object({
          base: z.string().regex(/^[0-9a-f]{64}$/),
          order: z.array(z.number().int().min(-1)),
          orderHash: z.string().regex(/^[0-9a-f]{64}$/),
          contentHash: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .optional()
        })
        .optional(),
      sessionIndex: AiVaultSessionIndexCheckpointSchema.optional()
    })
    .refine(
      (value) =>
        !value.unchanged ||
        (value.fingerprint !== undefined &&
          value.sessionDelta === undefined &&
          value.sessions.length === 0 &&
          value.issues.length === 0),
      'Invalid unchanged response'
    )
)

/** Older full snapshots can salvage supported rows; a partial result cannot serve as a delta base. */
export function readAiVaultListResult(
  value: unknown,
  recoverLegacyRows: boolean
): AiVaultListResult | null {
  const envelope = aiVaultListResultEnvelopeSchema.safeParse(value)
  if (!envelope.success) {
    return null
  }
  const { sessionIndex, sessionDelta, hiddenRowCount, fingerprint, unchanged, scannedAt } =
    envelope.data
  const allowPartial = recoverLegacyRows && !sessionIndex && !sessionDelta && !unchanged
  const sessions: AiVaultSession[] = []
  const ids = new Set<string>()
  let malformed = 0
  for (const row of envelope.data.sessions) {
    const parsed = AiVaultSessionRowSchema.safeParse(row)
    if (!parsed.success) {
      if (!allowPartial) {
        return null
      }
      malformed++
      continue
    }
    if (ids.has(parsed.data.id)) {
      return null
    }
    ids.add(parsed.data.id)
    if (isAiVaultAgent(parsed.data.agent)) {
      sessions.push({ ...parsed.data, agent: parsed.data.agent })
    }
  }
  if (malformed && !ids.size) {
    return null
  }
  const issues: AiVaultScanIssue[] = []
  for (const issue of envelope.data.issues) {
    const parsed = AiVaultScanIssueSchema.safeParse(issue)
    if (!parsed.success) {
      return null
    }
    if (isAiVaultAgent(parsed.data.agent)) {
      issues.push({ ...parsed.data, agent: parsed.data.agent })
    }
  }
  if (malformed) {
    issues.push({
      agent: 'codex',
      path: 'aiVault.listSessions',
      ...aiVaultScanIssueText('invalidResultsSkipped', { params: { count: malformed } })
    })
  }
  const complete = sessions.length === envelope.data.sessions.length
  return {
    sessions,
    issues,
    scannedAt,
    ...(hiddenRowCount ? { hiddenRowCount } : {}),
    ...(fingerprint && complete ? { fingerprint } : {}),
    ...(unchanged ? { unchanged } : {}),
    ...(sessionDelta ? { sessionDelta } : {}),
    ...(sessionIndex && complete ? { sessionIndex } : {})
  }
}
