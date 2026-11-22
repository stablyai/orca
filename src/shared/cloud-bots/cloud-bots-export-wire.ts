// C1: GET /v1/cloud-bots/:botId/export?before=<run createdAt> (`configure`, WS-17). Everything the
// team holds about one bot, for its own records, one page of runs at a time (newest first; pass
// `nextBefore` as `before`). Never in it: a secret value or name, a token or credential, or a private
// transcript event (public and members audience only). The shape mirrors the connector's export.ts.
// Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { PolicyView } from './cloud-bots-policy-wire'
import {
  ArtifactId,
  BotId,
  ConversationId,
  EpochMs,
  GitSha,
  RouteId,
  RunId,
  Sha256Hex,
  TaskKey,
  UserId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

export const ExportBotQuery = z.strictObject({
  before: z.coerce.number().int().positive().optional()
})

const ExportedRun = z.looseObject({
  runId: RunId,
  conversationId: ConversationId,
  policyRev: z.number().int().positive(),
  requesterUserId: UserId,
  phase: z.string(),
  waitReason: z.string().nullable(),
  repoFullName: z.string(),
  baseRef: z.string(),
  baseSha: GitSha.nullable(),
  stoppedAt: EpochMs.nullable(),
  outcomeSummary: z.string().nullable(),
  createdAt: EpochMs,
  updatedAt: EpochMs,
  finishedAt: EpochMs.nullable(),
  tasks: z.array(
    z.looseObject({
      key: TaskKey,
      title: z.string(),
      kind: z.string(),
      state: z.string(),
      acceptedCommitSha: GitSha.nullable(),
      createdAt: EpochMs,
      settledAt: EpochMs.nullable()
    })
  ),
  publications: z.array(
    z.looseObject({
      prKey: z.string(),
      trigger: z.string(),
      prState: z.string(),
      state: z.string(),
      prNumber: z.number().int().positive().nullable(),
      prUrl: z.string().nullable(),
      createdAt: EpochMs,
      updatedAt: EpochMs
    })
  ),
  mergeIntents: z.array(
    z.looseObject({
      prKey: z.string(),
      prNumber: z.number().int().positive(),
      source: z.string(),
      method: z.string(),
      state: z.string(),
      mergeSha: GitSha.nullable(),
      createdAt: EpochMs,
      updatedAt: EpochMs
    })
  ),
  /** Public and members audience only. `body` is the stored JSON as is. */
  transcript: z.array(
    z.looseObject({
      seq: z.number().int().positive(),
      kind: z.string(),
      audience: openEnum(['public', 'members']),
      authorUserId: UserId.nullable(),
      body: z.unknown(),
      artifactId: ArtifactId.nullable(),
      createdAt: EpochMs
    })
  ),
  artifacts: z.array(
    z.looseObject({
      artifactId: ArtifactId,
      kind: z.string(),
      bytes: z.number().int().nonnegative().nullable(),
      sha256: Sha256Hex.nullable(),
      state: openEnum(['available', 'expired', 'deleted']),
      retainUntil: EpochMs,
      createdAt: EpochMs
    })
  )
})

export const ExportBotResponse = z.looseObject({
  v: WireVersion,
  exportedAt: EpochMs,
  bot: z.looseObject({
    botId: BotId,
    name: z.string(),
    handle: z.string().nullable(),
    state: z.string(),
    pauseReason: z.string().nullable(),
    activePolicyRev: z.number().int().positive(),
    createdByUserId: UserId,
    createdAt: EpochMs,
    updatedAt: EpochMs
  }),
  /** Each revision without `secretNames`; a team-key payer without its key name. */
  policyRevisions: z.array(PolicyView.omit({ secretNames: true })),
  grants: z.array(
    z.looseObject({
      principal: z.looseObject({ kind: z.string(), ref: z.string() }),
      capability: z.string(),
      grantedByUserId: UserId,
      createdAt: EpochMs,
      revokedAt: EpochMs.nullable()
    })
  ),
  routes: z.array(
    z.looseObject({
      routeId: RouteId,
      source: z.string(),
      scope: z.unknown(),
      eventPolicy: z.unknown(),
      conversationMode: z.string(),
      state: z.string(),
      createdAt: EpochMs,
      updatedAt: EpochMs
    })
  ),
  /** Who the bot's agent login belongs to; never the credential. */
  agentLogin: z
    .looseObject({
      holderUserId: UserId,
      agent: z.string(),
      state: z.string(),
      consentedAt: EpochMs
    })
    .nullable(),
  runs: z.array(ExportedRun),
  nextBefore: EpochMs.nullable()
})
export type ExportBotResponse = z.infer<typeof ExportBotResponse>
