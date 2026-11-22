// C1: GET /v1/cloud-bots/:botId/export (`configure`, WS-17). Everything the team holds about one
// bot, for its own records: no secrets, no holder credential, and transcripts in the members
// audience only (never private). Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { RunArtifactView } from './cloud-bots-artifact-wire'
import { TranscriptEvent } from './cloud-bots-conversation-wire'
import { PolicyView } from './cloud-bots-policy-wire'
import { PublicationView, RunSummary, TaskView } from './cloud-bots-run-wire'
import { BotView, GrantView, RouteView } from './cloud-bots-wire'
import { EpochMs } from './cloud-bots-wire-primitives'

export const ExportBotResponse = z.looseObject({
  exportedAt: EpochMs,
  bot: BotView,
  policyRevisions: z.array(PolicyView),
  grants: z.array(GrantView),
  routes: z.array(RouteView),
  runs: z.array(
    z.looseObject({
      run: RunSummary,
      tasks: z.array(TaskView),
      publications: z.array(PublicationView),
      /** Members audience only. */
      transcript: z.array(TranscriptEvent),
      artifacts: z.array(RunArtifactView)
    })
  )
})
export type ExportBotResponse = z.infer<typeof ExportBotResponse>
