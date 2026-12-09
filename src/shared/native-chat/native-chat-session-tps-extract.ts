import type { AgentSessionContextUsage } from '../agent-session/conversation-context/agent-session-context-usage'
import { latestAgentSessionContextClearSequence } from '../agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import { readAgentJournalTurn } from '../agent-session/lifecycle/records/agent-session-turn-record'

export type NativeChatSessionTpsSource = 'exact' | 'estimated'

export type NativeChatSessionTpsSnapshot = {
  sessionId: string
  turnKey: string
  /** Tokens per second (> 0). */
  tps: number
  /** 'exact' when computed from provider-reported outputTokens; 'estimated' when derived from streamed text. */
  source: NativeChatSessionTpsSource
  /** True while the turn is actively generating. */
  live: boolean
  /** Output token count used for the calculation (window delta for rolling live rates; turn total for averages). */
  outputTokens: number
  /** Duration in milliseconds used as the denominator. */
  durationMs: number
  /** Updated wall-clock timestamp (ms). */
  updatedAt: number
}

export type SessionTpsObservationInput = {
  journalItems: readonly AgentJournalRenderItem[]
  latestTurn?: AgentJournalTurnLifecycle | null
  turnId?: string | null
  liveContextUsage?: AgentSessionContextUsage | null
  isWorking: boolean
}

export type ExtractedTurnOutputStats = {
  turnKey: string
  turnItemId: string | null
  isStreaming: boolean
  exactOutputTokens: number | null
  estimatedOutputTokens: number
  outputChars: number
  startedAt: number | null
  completedAt: number | null
  durationMs: number | null
  firstObservedAt: number | null
  lastObservedAt: number | null
}

function isCjkCodeUnit(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  )
}

/**
 * Estimates output tokens from streamed text using a bilingual CJK + ASCII heuristic:
 * CJK ideographs and full-width punctuation average ~0.65 tok/char; ASCII/Latin averages ~0.25 tok/char.
 */
export function estimateTokensFromText(text: string): number {
  if (!text) {
    return 0
  }
  let cjkChars = 0
  let otherChars = 0
  for (let i = 0; i < text.length; i += 1) {
    if (isCjkCodeUnit(text.charCodeAt(i))) {
      cjkChars += 1
    } else {
      otherChars += 1
    }
  }
  return cjkChars * 0.65 + otherChars * 0.25
}

function readExactOutputTokens(usage: AgentSessionContextUsage | null | undefined): {
  outputTokens: number
  capturedAt: number
} | null {
  const spendOutput = usage?.turnSpend?.outputTokens
  if (typeof spendOutput === 'number' && Number.isFinite(spendOutput) && spendOutput > 0) {
    const capturedAt = Math.max(usage?.used?.capturedAt ?? 0, usage?.window?.capturedAt ?? 0)
    return { outputTokens: spendOutput, capturedAt }
  }
  const used = usage?.used
  if (!used || used.kind !== 'estimate') {
    return null
  }
  const output = used.usage.outputTokens
  if (typeof output !== 'number' || !Number.isFinite(output) || output <= 0) {
    return null
  }
  return { outputTokens: output, capturedAt: used.capturedAt }
}

function positiveMs(value: number | undefined | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function isSubagentItem(item: AgentJournalRenderItem): boolean {
  return Boolean(item.agentId || item.parentAgentId)
}

function belongsToTargetTurn(
  item: AgentJournalRenderItem,
  targetTurnItemId: string | null,
  turnStartSequence: number,
  excludedTurnItemIds: ReadonlySet<string>
): boolean {
  if (isSubagentItem(item)) {
    return false
  }
  if (targetTurnItemId !== null && item.turnScope?.kind === 'turn') {
    return item.turnScope.turnItemId === targetTurnItemId
  }
  if (
    targetTurnItemId === null &&
    item.turnScope?.kind === 'turn' &&
    excludedTurnItemIds.has(item.turnScope.turnItemId)
  ) {
    return false
  }
  return item.sequence >= turnStartSequence
}

export function extractTurnOutputStats(
  input: SessionTpsObservationInput
): ExtractedTurnOutputStats | null {
  const { journalItems, latestTurn, turnId, liveContextUsage, isWorking } = input
  const clearedSequence = latestAgentSessionContextClearSequence(journalItems)
  const scopedItems =
    clearedSequence > 0
      ? journalItems.filter((item) => item.sequence > clearedSequence)
      : journalItems

  let targetTurnRow: { item: AgentJournalRenderItem; turn: AgentJournalTurnLifecycle } | null = null
  const loadedTurnItemIds = new Set<string>()
  let newestLoadedTurnSequence = 0
  for (const item of scopedItems) {
    if (isSubagentItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    loadedTurnItemIds.add(item.itemId)
    if (item.sequence > newestLoadedTurnSequence) {
      newestLoadedTurnSequence = item.sequence
    }
    if (turnId) {
      if (turn.turnId === turnId) {
        targetTurnRow = { item, turn }
        break
      }
      continue
    }
    if (targetTurnRow === null || item.sequence >= targetTurnRow.item.sequence) {
      targetTurnRow = { item, turn }
    }
  }

  let effectiveTurn: AgentJournalTurnLifecycle | null = targetTurnRow?.turn ?? null
  let unloadedTurn = false
  if (latestTurn) {
    if (!effectiveTurn) {
      effectiveTurn = latestTurn
      unloadedTurn = true
    } else if (latestTurn.turnId === effectiveTurn.turnId) {
      if (
        latestTurn.completedAt !== undefined ||
        latestTurn.durationMs !== undefined ||
        latestTurn.contextUsage !== undefined ||
        latestTurn.state !== effectiveTurn.state
      ) {
        effectiveTurn = {
          ...effectiveTurn,
          ...latestTurn,
          contextUsage: latestTurn.contextUsage ?? effectiveTurn.contextUsage
        }
      }
    } else if (!turnId || latestTurn.turnId === turnId) {
      // Latest active turn is not loaded in scopedItems yet: use it independently and
      // discard the older loaded turn row so prior turn usage/text never bleeds into it.
      targetTurnRow = null
      effectiveTurn = latestTurn
      unloadedTurn = true
    }
  } else if (turnId && !targetTurnRow) {
    unloadedTurn = true
  }

  let lastUserSequence = 0
  let lastUserItemId: string | null = null
  for (const item of scopedItems) {
    if (isSubagentItem(item)) {
      continue
    }
    if (
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      item.sequence >= lastUserSequence
    ) {
      lastUserSequence = item.sequence
      lastUserItemId = item.itemId
    }
  }

  const targetTurnItemId = targetTurnRow?.item.itemId ?? null
  let turnStartSequence = lastUserSequence
  let hasTrustworthyTextBoundary = true
  if (targetTurnRow) {
    if (effectiveTurn?.userItemId) {
      const userRow = scopedItems.find((item) => item.itemId === effectiveTurn.userItemId)
      turnStartSequence = userRow ? userRow.sequence : targetTurnRow.item.sequence
    } else {
      turnStartSequence = Math.min(
        targetTurnRow.item.sequence,
        lastUserSequence || targetTurnRow.item.sequence
      )
    }
  } else if (unloadedTurn) {
    const userRow = effectiveTurn?.userItemId
      ? scopedItems.find((item) => item.itemId === effectiveTurn.userItemId)
      : undefined
    if (userRow) {
      turnStartSequence = userRow.sequence
    } else if (lastUserSequence > newestLoadedTurnSequence) {
      turnStartSequence = lastUserSequence
    } else {
      // Neither the new turn row nor its user boundary is loaded: omit text estimation
      // so messages from earlier turns cannot bleed into the new turn's TPS.
      hasTrustworthyTextBoundary = false
    }
  }

  let outputChars = 0
  let estimatedOutputTokens = 0
  let firstObservedAt: number | null = null
  let lastObservedAt: number | null = null
  let lastMsgCompletedAt: number | null = null

  if (hasTrustworthyTextBoundary) {
    for (const item of scopedItems) {
      if (
        item.body.kind !== 'message' ||
        (item.body.role !== 'assistant' && item.body.role !== 'reasoning') ||
        !belongsToTargetTurn(item, targetTurnItemId, turnStartSequence, loadedTurnItemIds)
      ) {
        continue
      }
      let itemChars = 0
      for (const block of item.body.blocks) {
        if (
          block.type === 'text' &&
          block.text &&
          !block.failure &&
          !block.orcaStop &&
          !block.forkedFrom &&
          !block.harnessSwitch
        ) {
          itemChars += block.text.length
          estimatedOutputTokens += estimateTokensFromText(block.text)
        }
      }
      if (itemChars > 0) {
        outputChars += itemChars
        const obs = positiveMs(item.observedAt)
        if (obs !== null) {
          firstObservedAt = firstObservedAt === null ? obs : Math.min(firstObservedAt, obs)
          lastObservedAt = lastObservedAt === null ? obs : Math.max(lastObservedAt, obs)
        }
        const comp = positiveMs(item.body.completedAt)
        if (comp !== null) {
          lastMsgCompletedAt =
            lastMsgCompletedAt === null ? comp : Math.max(lastMsgCompletedAt, comp)
        }
      }
    }
  }

  const turnExact = readExactOutputTokens(effectiveTurn?.contextUsage)
  const liveExact = readExactOutputTokens(liveContextUsage)
  const startedAt =
    positiveMs(effectiveTurn?.startedAt) ??
    positiveMs(effectiveTurn?.requestedAt) ??
    firstObservedAt
  let exactOutputTokens: number | null = turnExact?.outputTokens ?? null
  if (
    liveExact &&
    (startedAt === null || liveExact.capturedAt >= startedAt) &&
    (turnExact === null || liveExact.capturedAt >= turnExact.capturedAt)
  ) {
    exactOutputTokens = liveExact.outputTokens
  }

  if (exactOutputTokens === null && outputChars === 0 && !effectiveTurn) {
    return null
  }

  const turnKey =
    effectiveTurn?.turnId ??
    targetTurnItemId ??
    (lastUserItemId ? `user:${lastUserItemId}` : firstObservedAt ? `obs:${firstObservedAt}` : null)

  if (!turnKey) {
    return null
  }

  return {
    turnKey,
    turnItemId: targetTurnItemId,
    isStreaming: isWorking || effectiveTurn?.state === 'running',
    exactOutputTokens,
    estimatedOutputTokens,
    outputChars,
    startedAt,
    completedAt: positiveMs(effectiveTurn?.completedAt) ?? lastMsgCompletedAt,
    durationMs: positiveMs(effectiveTurn?.durationMs),
    firstObservedAt,
    lastObservedAt
  }
}
