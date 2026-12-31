// Live working chats, workers and runs that have no matching `working` bot item yet,
// merged into the In progress group of both single-bot and group Items panels.
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../agent-status/contracts/agent-status-freshness'
import { isLeadDoneUnderMonitoring } from '../../agent-status/lifecycle/agent-lead-status-fold'
import { getToneForAutomationRunStatus } from '../../automation-last-run'
import type { ExternalConversationLink } from '../../connectors/external-conversation-link'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import { sessionWorkerIsWorking } from '../../orchestration-session-workers'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { botActivityRowChat, type BotChatLookup } from '../groups/bot-group-items-scope'
import { botActivityRowWaitsOnOwner } from '../needs-you/bot-now'
import { scopeBotActivityForStatus, type BotOthersWorkScope } from '../sharing/bot-others-work'
import {
  indexText,
  matchIndexed,
  parseBotSearchQuery,
  type BotSearchRange
} from '../sidebar/bot-sidebar-search'
import type { BotActivity, BotSessionActivityRow, BotWorkerRow } from '../work/bot-activity-model'
import type { BotItem } from './bot-items'

const LIVE_TITLE_MAX = 200

type BotLiveWorkingKind = 'chat' | 'worker' | 'run' | 'thread'

type BotLiveWorkingTarget =
  | { kind: 'home-chat'; botId: string; sessionId: string | null }
  | { kind: 'session'; botId: string; sessionId: string }
  | { kind: 'group-room'; botId: string; sessionId: string; groupId: string; threadId?: string }
  | { kind: 'worker'; botId: string; row: BotWorkerRow }
  | {
      kind: 'automation-run'
      botId: string
      automationId: string
      runId: string
      sessionId: string | null
    }

export type BotLiveWorkingRow = {
  key: string
  kind: BotLiveWorkingKind
  botId: string
  botName: string
  agent: string | null
  /** Empty string signals the UI to show the localized fallback (Home Chat / New chat / Worker / thread). */
  title: string
  isHomeChat?: boolean
  threadSource?: ExternalConversationLink['source']
  sessionId: string | null
  place?: string | null
  startedAt: number | null
  target: BotLiveWorkingTarget
}

export type BotLiveWorkingItemRef = Pick<BotItem, 'owner' | 'chat' | 'madeBy' | 'links' | 'status'>

export type BotLiveSessionStatus = Pick<
  AgentStatusEntry,
  | 'state'
  | 'workingMode'
  | 'commandOnly'
  | 'prompt'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'mirroredEvidenceReceivedAt'
  | 'stateStartedAt'
  | 'turnStartedAt'
  | 'agentType'
  | 'interrupted'
  | 'sessionBoundary'
  | 'restoredUnconfirmed'
  | 'structuredHostOwned'
  | 'mainAgent'
>

export type BotLiveSessionInput = {
  sessionId: string
  /** Canonical chatId when /clear moved `sessionId` past the original chat record. */
  chatId?: string
  isHomeChat?: boolean
  groupRoom?: { groupId: string; threadId?: string; roomLabel?: string }
  title?: string | null
  status: BotLiveSessionStatus | null
  waitsOnBackground?: boolean
  closed?: boolean
  agent?: string | null
  place?: string | null
  startedAt?: number | null
}

export type BotLiveWorkingInput = {
  bot: {
    id: string
    name: string
    hostId: ExecutionHostId
    agent: string
    chatSessionId: string | null
  }
  /** Items already in the panel's `working` group (or all items; non-working items are ignored). */
  workingItems: readonly BotLiveWorkingItemRef[]
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  sessions: readonly BotLiveSessionInput[]
  /** Optional chat-id scope filter; null means all chats for this bot. */
  chatIds?: readonly string[] | null
  others?: BotOthersWorkScope
  workerChatOf?: BotChatLookup['workerChatOf']
  itemOfDispatch?: BotChatLookup['itemOf']
  now: number
}

const botSessionKey = (botId: string, sessionId: string): string => `${botId}\0${sessionId}`
const botAutomationKey = (botId: string, automationId: string): string =>
  `${botId}\0${automationId}`

function clipTitle(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) {
    return ''
  }
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? ''
  return firstLine.length > LIVE_TITLE_MAX
    ? `${sliceAtCodeUnitLimit(firstLine, LIVE_TITLE_MAX - 1)}…`
    : firstLine
}

function validStartedAt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** True only when a renderer/feed session entry represents active foreground work (never waiting on
 *  owner, done, interrupted, background-only monitoring, command-only, or stale). */
function isLiveWorkingAgentStatus(
  status: BotLiveSessionStatus | null | undefined,
  now: number
): boolean {
  if (!status || status.state !== 'working') {
    return false
  }
  if (
    status.sessionBoundary === true ||
    status.interrupted === true ||
    status.commandOnly === true
  ) {
    return false
  }
  if (!isAgentStatusFresh(status, now)) {
    return false
  }
  if (isLeadDoneUnderMonitoring(status)) {
    return false
  }
  const lead = status.mainAgent
  if (lead) {
    if (lead.state === 'blocked' || lead.state === 'waiting') {
      return false
    }
    if (lead.state === 'done' && (lead.outcome === 'failure' || lead.outcome === 'cancellation')) {
      return false
    }
  }
  return true
}

function isLiveWorkingWorkerRow(row: BotWorkerRow): boolean {
  if (botActivityRowWaitsOnOwner(row.dot)) {
    return false
  }
  if (row.dot !== 'working' && row.dot !== 'monitoring') {
    return false
  }
  if (row.worker && !sessionWorkerIsWorking(row.worker)) {
    return false
  }
  return true
}

type BotRunActivityRow = Extract<BotSessionActivityRow, { kind: 'run' }>
type BotThreadActivityRow = Extract<BotSessionActivityRow, { kind: 'thread' }>

function isLiveWorkingRunRow(row: BotRunActivityRow): boolean {
  if (getToneForAutomationRunStatus(row.status) !== 'running') {
    return false
  }
  if (row.dot === null) {
    return true
  }
  return !botActivityRowWaitsOnOwner(row.dot) && (row.dot === 'working' || row.dot === 'monitoring')
}

function isSessionExplicitlyNotWorking(
  session: BotLiveSessionInput | undefined,
  now: number
): boolean {
  return Boolean(
    session &&
    (session.waitsOnBackground === true ||
      session.closed === true ||
      (session.status !== null && !isLiveWorkingAgentStatus(session.status, now)))
  )
}

function isLiveWorkingThreadRow(row: BotThreadActivityRow): boolean {
  return !botActivityRowWaitsOnOwner(row.dot) && (row.dot === 'working' || row.dot === 'monitoring')
}

type WorkingDedupeIndex = {
  dispatchIds: Set<string>
  botSessions: Set<string>
  botAutomations: Set<string>
  homeBotIds: Set<string>
}

function buildWorkingDedupeIndex(items: readonly BotLiveWorkingItemRef[]): WorkingDedupeIndex {
  const dispatchIds = new Set<string>()
  const botSessions = new Set<string>()
  const botAutomations = new Set<string>()
  const homeBotIds = new Set<string>()

  for (const item of items) {
    if (item.status !== 'working') {
      continue
    }
    const ownerBotId = item.owner.botId
    if (item.chat.id) {
      botSessions.add(botSessionKey(ownerBotId, item.chat.id))
    }
    if (item.chat.kind === 'home') {
      homeBotIds.add(ownerBotId)
      if (item.madeBy?.chatId) {
        botSessions.add(botSessionKey(ownerBotId, item.madeBy.chatId))
      }
    }
    for (const link of item.links) {
      if (link.kind === 'dispatch') {
        if (link.ref) {
          dispatchIds.add(link.ref)
        }
        if (link.latest) {
          dispatchIds.add(link.latest)
        }
      } else if (link.kind === 'automation' && link.ref) {
        botAutomations.add(botAutomationKey(ownerBotId, link.ref))
      }
    }
  }

  return { dispatchIds, botSessions, botAutomations, homeBotIds }
}

function matchesChatScope(
  chatIds: readonly string[] | null | undefined,
  candidateIds: readonly (string | null | undefined)[]
): boolean {
  if (chatIds == null) {
    return true
  }
  if (chatIds.length === 0) {
    return false
  }
  return candidateIds.some((id) => Boolean(id && chatIds.includes(id)))
}

function compareLiveWorkingRows(a: BotLiveWorkingRow, b: BotLiveWorkingRow): number {
  return (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.key.localeCompare(b.key)
}

/** Collects read-only live working rows for one bot, deduplicated against its `working` items and
 *  across `bots.activity` and renderer/feed live sessions using stable identifiers. */
export function collectBotLiveWorkingRows(input: BotLiveWorkingInput): BotLiveWorkingRow[] {
  const { bot, workingItems, sessions, chatIds, others, workerChatOf, itemOfDispatch, now } = input
  if (chatIds !== null && chatIds !== undefined && chatIds.length === 0) {
    return []
  }

  const dedupe = buildWorkingDedupeIndex(workingItems)
  const activity = others
    ? scopeBotActivityForStatus(input.activity, others, bot.hostId)
    : input.activity

  const coveredDispatches = new Set(dedupe.dispatchIds)
  const coveredSessions = new Set(dedupe.botSessions)
  const coveredPanes = new Set<string>()
  const lookup: BotChatLookup = {
    homeChatId: bot.chatSessionId,
    itemOf: (dispatchId) => itemOfDispatch?.(dispatchId) ?? null,
    workerChatOf
  }

  const sessionById = new Map<string, BotLiveSessionInput>()
  for (const session of sessions) {
    sessionById.set(session.sessionId, session)
    if (session.chatId && session.chatId !== session.sessionId) {
      sessionById.set(session.chatId, session)
    }
  }

  const rows: BotLiveWorkingRow[] = []

  // 1. Workers from bots.activity
  for (const workerRow of activity.workers) {
    const workerSessionId = workerRow.worker?.chatSessionId ?? null
    const dispatchId = workerRow.dispatchId || null
    const paneKey = workerRow.paneKey ?? workerRow.worker?.paneKey ?? null

    if (!isLiveWorkingWorkerRow(workerRow)) {
      // Prevent resting/waiting/background-waiting worker chats from leaking via renderer sessions.
      if (workerSessionId) {
        coveredSessions.add(botSessionKey(bot.id, workerSessionId))
      }
      if (paneKey) {
        coveredPanes.add(paneKey)
      }
      continue
    }

    const alreadyCoveredByItem =
      (dispatchId !== null && coveredDispatches.has(dispatchId)) ||
      (workerSessionId !== null && coveredSessions.has(botSessionKey(bot.id, workerSessionId))) ||
      (paneKey !== null && coveredPanes.has(paneKey))

    if (dispatchId) {
      coveredDispatches.add(dispatchId)
    }
    if (workerSessionId) {
      coveredSessions.add(botSessionKey(bot.id, workerSessionId))
    }
    if (paneKey) {
      coveredPanes.add(paneKey)
    }

    if (alreadyCoveredByItem) {
      continue
    }

    if (chatIds != null) {
      const resolvedChat = botActivityRowChat(workerRow, lookup)
      if (!matchesChatScope(chatIds, [resolvedChat, workerSessionId])) {
        continue
      }
    }

    rows.push({
      key: `live:${bot.id}:worker:${dispatchId ?? workerRow.key}`,
      kind: 'worker',
      botId: bot.id,
      botName: bot.name,
      agent: workerRow.worker?.agent ?? bot.agent,
      title: clipTitle(workerRow.title),
      sessionId: workerSessionId,
      startedAt: validStartedAt(workerRow.worker?.startedAt ?? workerRow.at),
      target: { kind: 'worker', botId: bot.id, row: workerRow }
    })
  }

  // 2. Automation runs and external threads from bots.activity.inProgress
  for (const activityRow of activity.inProgress) {
    if (activityRow.kind === 'worker') {
      continue
    }
    if (activityRow.kind === 'run') {
      const sessionId = activityRow.sessionId
      const sessionEntry = sessionId ? sessionById.get(sessionId) : undefined
      if (!isLiveWorkingRunRow(activityRow) || isSessionExplicitlyNotWorking(sessionEntry, now)) {
        if (sessionId) {
          coveredSessions.add(botSessionKey(bot.id, sessionId))
        }
        continue
      }

      const coveredByItem =
        dedupe.botAutomations.has(botAutomationKey(bot.id, activityRow.automationId)) ||
        (sessionId !== null && coveredSessions.has(botSessionKey(bot.id, sessionId)))

      if (sessionId) {
        coveredSessions.add(botSessionKey(bot.id, sessionId))
      }

      if (coveredByItem) {
        continue
      }

      if (!matchesChatScope(chatIds, [sessionId])) {
        continue
      }

      rows.push({
        key: `live:${bot.id}:run:${activityRow.runId}`,
        kind: 'run',
        botId: bot.id,
        botName: bot.name,
        agent: sessionEntry?.status?.agentType ?? sessionEntry?.agent ?? bot.agent,
        title: clipTitle(activityRow.automationName),
        sessionId,
        startedAt: validStartedAt(
          sessionEntry?.status?.turnStartedAt ??
            sessionEntry?.status?.stateStartedAt ??
            activityRow.at
        ),
        target: {
          kind: 'automation-run',
          botId: bot.id,
          automationId: activityRow.automationId,
          runId: activityRow.runId,
          sessionId
        }
      })
      continue
    }

    // External thread row
    const sessionId = activityRow.sessionId
    const sessionEntry = sessionById.get(sessionId)
    if (!isLiveWorkingThreadRow(activityRow) || isSessionExplicitlyNotWorking(sessionEntry, now)) {
      coveredSessions.add(botSessionKey(bot.id, sessionId))
      continue
    }

    if (coveredSessions.has(botSessionKey(bot.id, sessionId))) {
      continue
    }
    coveredSessions.add(botSessionKey(bot.id, sessionId))

    if (!matchesChatScope(chatIds, [sessionId])) {
      continue
    }

    rows.push({
      key: `live:${bot.id}:thread:${sessionId}`,
      kind: 'thread',
      botId: bot.id,
      botName: bot.name,
      agent: sessionEntry?.status?.agentType ?? sessionEntry?.agent ?? bot.agent,
      title: clipTitle(activityRow.title),
      threadSource: activityRow.source,
      sessionId,
      startedAt: validStartedAt(
        sessionEntry?.status?.turnStartedAt ??
          sessionEntry?.status?.stateStartedAt ??
          activityRow.at
      ),
      target: { kind: 'session', botId: bot.id, sessionId }
    })
  }

  // 3. Renderer / feed live sessions (Home Chat, Side Chats, Group Member seats)
  for (const session of sessions) {
    const { sessionId, chatId, groupRoom } = session
    if (!sessionId || session.closed === true || session.waitsOnBackground === true) {
      continue
    }
    if (!isLiveWorkingAgentStatus(session.status, now)) {
      continue
    }
    if (others && (others.hasChat(sessionId) || (chatId ? others.hasChat(chatId) : false))) {
      continue
    }

    const isHomeChat =
      session.isHomeChat === true ||
      (bot.chatSessionId !== null &&
        (sessionId === bot.chatSessionId || chatId === bot.chatSessionId))

    const coveredByItemOrActivity =
      coveredSessions.has(botSessionKey(bot.id, sessionId)) ||
      (chatId !== undefined && coveredSessions.has(botSessionKey(bot.id, chatId))) ||
      (isHomeChat && dedupe.homeBotIds.has(bot.id))

    if (coveredByItemOrActivity) {
      continue
    }

    if (!matchesChatScope(chatIds, [sessionId, chatId])) {
      continue
    }

    coveredSessions.add(botSessionKey(bot.id, sessionId))
    if (chatId) {
      coveredSessions.add(botSessionKey(bot.id, chatId))
    }

    const startedAt = validStartedAt(
      session.status?.turnStartedAt ?? session.status?.stateStartedAt ?? session.startedAt
    )
    const rawTitle = groupRoom?.roomLabel
      ? groupRoom.roomLabel
      : isHomeChat
        ? ''
        : clipTitle(session.title) || clipTitle(session.status?.prompt)

    const target: BotLiveWorkingTarget = groupRoom
      ? {
          kind: 'group-room',
          botId: bot.id,
          sessionId,
          groupId: groupRoom.groupId,
          ...(groupRoom.threadId ? { threadId: groupRoom.threadId } : {})
        }
      : isHomeChat
        ? { kind: 'home-chat', botId: bot.id, sessionId }
        : { kind: 'session', botId: bot.id, sessionId }

    rows.push({
      key: `live:${bot.id}:chat:${sessionId}`,
      kind: 'chat',
      botId: bot.id,
      botName: bot.name,
      agent: session.status?.agentType ?? session.agent ?? bot.agent,
      title: rawTitle,
      ...(isHomeChat ? { isHomeChat: true } : {}),
      sessionId,
      ...(session.place ? { place: session.place } : {}),
      startedAt,
      target
    })
  }

  rows.sort(compareLiveWorkingRows)
  return rows
}

/** Merges live working rows across multiple bots (e.g. a group's members), preserving per-bot
 *  deduplication so one member's working item never suppresses another member's live work. */
export function mergeBotLiveWorkingRows(
  inputs: readonly BotLiveWorkingInput[]
): BotLiveWorkingRow[] {
  return inputs.flatMap(collectBotLiveWorkingRows).sort(compareLiveWorkingRows)
}

/** Collects unfiltered live working rows for panel header counting, returning empty while
 *  unfiltered working items have not loaded yet so a scoped/filtered read never leaks
 *  out-of-filter working items into the header count. */
export function collectBotHeaderLiveWorkingRows(
  input: Omit<BotLiveWorkingInput, 'workingItems' | 'chatIds'> & {
    unfilteredWorkingItems: readonly BotLiveWorkingItemRef[] | null
  }
): BotLiveWorkingRow[] {
  if (input.unfilteredWorkingItems === null) {
    return []
  }
  return collectBotLiveWorkingRows({
    ...input,
    workingItems: input.unfilteredWorkingItems,
    chatIds: null
  })
}

/** Counts live chat rows not already included in `botNow` (`useBotNow` tracks only
 *  `bot.chatSessionId`): side chats, group seats, and any Home Chat successor session
 *  created by `/clear`. */
export function botLiveWorkingExtraChatCount(
  rows: readonly BotLiveWorkingRow[],
  homeChatSessionId: string | null
): number {
  return rows.filter(
    (row) => row.kind === 'chat' && (!row.isHomeChat || row.sessionId !== homeChatSessionId)
  ).length
}

/** Filters live working rows using the same query matcher as `createBotItemsSearchIndex`. */
export function filterBotLiveWorkingRowsByQuery(
  rows: readonly BotLiveWorkingRow[],
  query: string,
  resolveTitle: (row: BotLiveWorkingRow) => string
): { rows: BotLiveWorkingRow[]; matches: ReadonlyMap<string, readonly BotSearchRange[]> } | null {
  const parsed = parseBotSearchQuery(query)
  if (!parsed) {
    return null
  }
  const matched: BotLiveWorkingRow[] = []
  const matches = new Map<string, readonly BotSearchRange[]>()
  for (const row of rows) {
    const titleRanges = matchIndexed(indexText(resolveTitle(row)), parsed)
    if (titleRanges) {
      matched.push(row)
      matches.set(row.key, titleRanges)
    }
  }
  return { rows: matched, matches }
}
