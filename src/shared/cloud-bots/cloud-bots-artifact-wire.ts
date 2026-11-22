// C1: run artifacts (transcripts, review diffs, test logs, summaries), as RunDetail and the bot
// export list them (DESIGN 6.1, 13.17). Content streams through GET /v1/cloud-bots/artifacts/:id
// after a live check; an expired one answers 410 `artifact_expired`. Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { ArtifactId, AttemptId, EpochMs, GitSha, openEnum } from './cloud-bots-wire-primitives'

export const ARTIFACT_KINDS = ['transcript', 'review_diff', 'test_log', 'summary'] as const
export const ARTIFACT_STATES = ['available', 'expired', 'deleted'] as const

export const RunArtifactView = z.looseObject({
  artifactId: ArtifactId,
  kind: openEnum(ARTIFACT_KINDS),
  attemptId: AttemptId.nullable(),
  state: openEnum(ARTIFACT_STATES),
  retainUntil: EpochMs,
  bytes: z.number().int().nonnegative().optional()
})
export type RunArtifactView = z.infer<typeof RunArtifactView>

/** How a writer task's latest attempt got its workspace (DESIGN 4.4.2). */
export const WorkspaceLastStart = z.looseObject({
  attemptNo: z.number().int().positive(),
  allocation: openEnum(['original', 'rebuilt', 'fresh']),
  startSha: GitSha.nullable()
})
