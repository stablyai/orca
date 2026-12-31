import {
  readClaudeModelFallbackFrame,
  claudeModelFallbackText
} from '../../native-chat/transcript/notices/claude-model-fallback'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../journal/agent-session-turn-notice'
import { readWholeAgentSessionFailureFact } from '../failures/agent-session-failure'
import {
  claudeUncheckedActionsFailureWords,
  isClaudeUncheckedActionsFrame
} from '../../native-chat/transcript/notices/claude-unchecked-actions-result'
import type { AgentJournalStatusItem } from '../journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../journal/agent-session-journal-turn-scope'
import { readAgentSessionOrcaStop } from '../lifecycle/stopping/agent-session-orca-stop'
import { automationResultNoteOf } from '../../bots/automations/bot-automation-result-note'
import { botMemoryUpdatedNoteOf } from '../../bots/soul-memory/bot-memory-updated-note'
import { botContextNoteOf } from '../../bots/turns/bot-context-note'
import { tidyUpNoteOf } from '../../bots/soul-memory/bot-tidy-up'
import {
  lookAroundOffNoteOf,
  tidyUpOffNoteOf
} from '../../bots/look-around/bot-look-around-off-note'
import { connectorOfferOf } from '../../bots/connectors/bot-connector-offer'
import { botCreateOfferOf } from '../../bots/create/bot-proposal'
import { botImportDoneOf, botImportPlanOf } from '../../bots/create/bot-import-cards'
import { botRequestCardOf } from '../../bots/requests/bot-request-card'
import { googleSetupCardOf } from '../../google/google-setup-card'
import { composioSetupCardOf } from '../../composio/composio-setup-card'
import type { NativeChatTextBlock } from '../../native-chat/native-chat-types'
import { SentSessionRequestSchema } from '../../native-chat/transcript/events/sent-session-request'
import {
  AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION,
  isAgentSessionLegacyCompactionResult
} from '../conversation-context/agent-session-compaction'

/** A status row as the line a chat paints: named fields only, so a host-only key never leaks. */
export function structuredAgentSessionStatusBlock(
  body: AgentJournalStatusItem,
  turnScope?: AgentJournalTurnScope,
  itemId?: string
): NativeChatTextBlock {
  const orcaStop = readAgentSessionOrcaStop(body.orcaStop)
  const storedFailure = readWholeAgentSessionFailureFact(body.failure)
  // Older hosts wrote the finished reply as this row's error text; read it as the failure it was.
  const uncheckedActions =
    !storedFailure &&
    !orcaStop &&
    body.presentation === undefined &&
    body.tone === 'error' &&
    isClaudeUncheckedActionsFrame(body.providerFrame)
      ? claudeUncheckedActionsFailureWords()
      : null
  const failure = storedFailure ?? uncheckedActions?.failure
  const automationResult = automationResultNoteOf(body)
  const botContext = botContextNoteOf(body)
  const botMemoryUpdated = botMemoryUpdatedNoteOf(body)
  const tidyUp = tidyUpNoteOf(body)
  const lookAroundOff = lookAroundOffNoteOf(body)
  const tidyUpOff = tidyUpOffNoteOf(body)
  const connectorOffer = connectorOfferOf(body)
  const botCreateOffer = botCreateOfferOf(body)
  const botImportPlan = botImportPlanOf(body)
  const botImportDone = botImportDoneOf(body)
  const botRequest = botRequestCardOf(body)
  const sentSessionRequest =
    'sentSessionRequest' in body
      ? SentSessionRequestSchema.safeParse(body.sentSessionRequest)
      : null
  const modelFallback =
    !failure && !orcaStop && body.presentation === undefined && body.tone === undefined
      ? readClaudeModelFallbackFrame(body.providerFrame)
      : null
  const googleSetup = googleSetupCardOf(body)
  const composioSetup = composioSetupCardOf(body)
  const presentation =
    body.presentation ??
    (modelFallback ? AGENT_SESSION_TURN_NOTICE_PRESENTATION : undefined) ??
    (body.tone === 'warning' && itemId !== undefined && isAgentSessionLegacyCompactionResult(itemId)
      ? AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION
      : undefined)
  return {
    type: 'text',
    text:
      uncheckedActions?.text ??
      (modelFallback ? claudeModelFallbackText(modelFallback) : body.text),
    ...(presentation !== undefined ? { presentation } : {}),
    ...(body.contextClear !== undefined ? { contextClear: body.contextClear } : {}),
    ...(body.tone !== undefined ? { tone: body.tone } : modelFallback ? { tone: 'notice' } : {}),
    ...(body.providerFrame ? { providerFrame: body.providerFrame } : {}),
    ...(failure ? { failure } : {}),
    ...(body.liveRetryShown === true ? { liveRetryShown: true as const } : {}),
    ...(body.ciResultAt !== undefined ? { ciResultAt: body.ciResultAt } : {}),
    ...(automationResult ? { automationResult } : {}),
    ...(botContext ? { botContext } : {}),
    ...(botMemoryUpdated ? { botMemoryUpdated } : {}),
    ...(tidyUp ? { tidyUp } : {}),
    ...(lookAroundOff ? { lookAroundOff } : {}),
    ...(tidyUpOff ? { tidyUpOff } : {}),
    ...(connectorOffer ? { connectorOffer } : {}),
    ...(botCreateOffer ? { botCreateOffer } : {}),
    ...(botImportPlan ? { botImportPlan } : {}),
    ...(botImportDone ? { botImportDone } : {}),
    ...(botRequest ? { botRequest } : {}),
    ...(sentSessionRequest?.success ? { sentSessionRequest: sentSessionRequest.data } : {}),
    ...(googleSetup ? { googleSetup } : {}),
    ...(composioSetup ? { composioSetup } : {}),
    ...(body.forkedFrom
      ? {
          forkedFrom: {
            sessionId: body.forkedFrom.sessionId,
            ...(body.forkedFrom.sourceForked ? { sourceForked: true as const } : {}),
            ...(body.forkedFrom.sourceMissing ? { sourceMissing: true as const } : {}),
            ...(body.forkedFrom.sourceKeepsSchedules ? { sourceKeepsSchedules: true as const } : {})
          }
        }
      : {}),
    ...(body.harnessSwitch
      ? {
          harnessSwitch: {
            fromAgent: body.harnessSwitch.fromAgent,
            toAgent: body.harnessSwitch.toAgent,
            ...(body.harnessSwitch.fromModel ? { fromModel: body.harnessSwitch.fromModel } : {}),
            ...(body.harnessSwitch.toModel ? { toModel: body.harnessSwitch.toModel } : {}),
            ...(body.harnessSwitch.fromModelLabel
              ? { fromModelLabel: body.harnessSwitch.fromModelLabel }
              : {}),
            ...(body.harnessSwitch.toModelLabel
              ? { toModelLabel: body.harnessSwitch.toModelLabel }
              : {}),
            ...(body.harnessSwitch.changedBy ? { changedBy: body.harnessSwitch.changedBy } : {})
          }
        }
      : {}),
    ...(body.compaction && presentation === 'compaction'
      ? {
          compaction: {
            ...(body.compaction.evidence ? { evidence: body.compaction.evidence } : {}),
            ...(body.compaction.tokensBefore ? { tokensBefore: body.compaction.tokensBefore } : {}),
            ...(body.compaction.tokensAfter ? { tokensAfter: body.compaction.tokensAfter } : {}),
            ...(body.compaction.summary ? { summary: body.compaction.summary } : {}),
            ...(body.compaction.summaryTruncated ? { summaryTruncated: true as const } : {}),
            ...(body.compaction.idle ? { idle: true as const } : {})
          }
        }
      : {}),
    ...(failure?.kind === 'usageLimitReached' && turnScope?.kind === 'turn'
      ? { usageLimitTurnItemId: turnScope.turnItemId }
      : {}),
    ...(orcaStop
      ? {
          orcaStop: {
            ...orcaStop,
            ...(turnScope?.kind === 'turn' ? { turnItemId: turnScope.turnItemId } : {})
          }
        }
      : {})
  }
}
