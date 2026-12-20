import type { AgentType } from '../agent-status/contracts/agent-status-types'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { TabGroupLayoutNode } from '../workspace-layout/tab-groups/tab-types'
import type { WindowWorkspaceRef } from './window-claims'

export const BOT_VIEW_PAYLOAD_VERSION = 1 as const
export const OWNERSHIP_OPEN_BOT_VIEW_CHANNEL = 'ownership:openBotView'
export const OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL = 'ownership:getBotViewState'
export const OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL = 'ownership:saveBotViewState'
export const OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL = 'ownership:updateBotViewTitle'

const MAX_LAYOUT_DEPTH = 32

export type BotViewTarget = {
  readonly hostId: ExecutionHostId
  readonly botId: string
  readonly homeWorkspaceKey: string
  readonly sessionId?: string
  readonly title?: string
}

export type OpenBotViewResult =
  | { readonly ok: true; readonly windowKey: string }
  | { readonly ok: false; readonly code: 'invalid_target' | 'open_failed' }

export type BotViewPersistedTab = {
  readonly id: string
  readonly worktreeId: string
  readonly groupId: string
  readonly contentType: 'agent-session' | 'room'
  readonly entityId: string
  readonly label: string
  readonly executionHostId?: ExecutionHostId
  readonly agentSessionAgent?: AgentType
  readonly isPinned?: boolean
  readonly createdAt: number
}

export type BotViewPersistedGroup = {
  readonly id: string
  readonly tabOrder: readonly string[]
  readonly activeTabId: string | null
  readonly recentTabIds: readonly string[]
}

export type BotViewPersistedWorkspace = {
  readonly tabs: readonly BotViewPersistedTab[]
  readonly groups: readonly BotViewPersistedGroup[]
  readonly activeGroupId: string | null
  readonly layout?: TabGroupLayoutNode
}

export type BotViewWindowPayload = {
  readonly v: typeof BOT_VIEW_PAYLOAD_VERSION
  readonly kind: 'bot-view'
  readonly activeBot: BotViewTarget | null
  readonly activeWorkspace: WindowWorkspaceRef | null
  readonly workspaces: Readonly<Record<string, BotViewPersistedWorkspace>>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function parseExecutionHost(value: unknown): ExecutionHostId | null {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseRoutableExecutionHostId(value)
  return parsed && parsed.id === value ? parsed.id : null
}

export function parseBotViewTarget(raw: unknown): BotViewTarget | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const hostId = parseExecutionHost(raw.hostId)
  const botId = nonEmptyString(raw.botId)
  const homeWorkspaceKey = nonEmptyString(raw.homeWorkspaceKey)
  if (!hostId || !botId || !homeWorkspaceKey) {
    return null
  }
  const sessionId = nonEmptyString(raw.sessionId) ?? undefined
  const title = nonEmptyString(raw.title) ?? undefined
  return {
    hostId,
    botId,
    homeWorkspaceKey,
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(title !== undefined ? { title } : {})
  }
}

function parseWorkspaceRef(raw: unknown): WindowWorkspaceRef | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const hostId = parseExecutionHost(raw.hostId)
  const workspaceKey = nonEmptyString(raw.workspaceKey)
  if (!hostId || !workspaceKey) {
    return null
  }
  return { hostId, workspaceKey }
}

function parseLayoutNode(raw: unknown, depth = 0): TabGroupLayoutNode | undefined {
  if (depth > MAX_LAYOUT_DEPTH || !isPlainRecord(raw)) {
    return undefined
  }
  if (raw.type === 'leaf') {
    const groupId = nonEmptyString(raw.groupId)
    return groupId ? { type: 'leaf', groupId } : undefined
  }
  if (raw.type === 'split') {
    if (raw.direction !== 'horizontal' && raw.direction !== 'vertical') {
      return undefined
    }
    const first = parseLayoutNode(raw.first, depth + 1)
    const second = parseLayoutNode(raw.second, depth + 1)
    if (!first || !second) {
      return undefined
    }
    const ratio =
      typeof raw.ratio === 'number' && Number.isFinite(raw.ratio) && raw.ratio > 0 && raw.ratio < 1
        ? raw.ratio
        : undefined
    return {
      type: 'split',
      direction: raw.direction,
      first,
      second,
      ...(ratio !== undefined ? { ratio } : {})
    }
  }
  return undefined
}

function parsePersistedTab(raw: unknown): BotViewPersistedTab | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const id = nonEmptyString(raw.id)
  const worktreeId = nonEmptyString(raw.worktreeId)
  const groupId = nonEmptyString(raw.groupId)
  const entityId = nonEmptyString(raw.entityId)
  if (!id || !worktreeId || !groupId || !entityId) {
    return null
  }
  if (raw.contentType !== 'agent-session' && raw.contentType !== 'room') {
    return null
  }
  const label = typeof raw.label === 'string' ? raw.label : ''
  const executionHostId =
    raw.executionHostId !== undefined
      ? (parseExecutionHost(raw.executionHostId) ?? undefined)
      : undefined
  const agentSessionAgent: AgentType | undefined =
    typeof raw.agentSessionAgent === 'string' && raw.agentSessionAgent.length > 0
      ? raw.agentSessionAgent
      : undefined
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0
  return {
    id,
    worktreeId,
    groupId,
    contentType: raw.contentType,
    entityId,
    label,
    ...(executionHostId !== undefined ? { executionHostId } : {}),
    ...(agentSessionAgent !== undefined ? { agentSessionAgent } : {}),
    ...(raw.isPinned === true ? { isPinned: true } : {}),
    createdAt
  }
}

function parsePersistedGroup(raw: unknown): BotViewPersistedGroup | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const id = nonEmptyString(raw.id)
  if (!id || !Array.isArray(raw.tabOrder)) {
    return null
  }
  const tabOrder = raw.tabOrder.filter((entry): entry is string => nonEmptyString(entry) !== null)
  const activeTabId = nonEmptyString(raw.activeTabId)
  const recentTabIds = Array.isArray(raw.recentTabIds)
    ? raw.recentTabIds.filter((entry): entry is string => nonEmptyString(entry) !== null)
    : []
  return { id, tabOrder, activeTabId, recentTabIds }
}

function parsePersistedWorkspace(raw: unknown): BotViewPersistedWorkspace | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.tabs) || !Array.isArray(raw.groups)) {
    return null
  }
  const tabs: BotViewPersistedTab[] = []
  const seenTabIds = new Set<string>()
  for (const item of raw.tabs) {
    const parsed = parsePersistedTab(item)
    if (parsed && !seenTabIds.has(parsed.id)) {
      seenTabIds.add(parsed.id)
      tabs.push(parsed)
    }
  }
  const groups: BotViewPersistedGroup[] = []
  const seenGroupIds = new Set<string>()
  for (const item of raw.groups) {
    const parsed = parsePersistedGroup(item)
    if (parsed && !seenGroupIds.has(parsed.id)) {
      seenGroupIds.add(parsed.id)
      const tabOrder = parsed.tabOrder.filter((tabId) => seenTabIds.has(tabId))
      const recentTabIds = parsed.recentTabIds.filter((tabId) => seenTabIds.has(tabId))
      const activeTabId =
        parsed.activeTabId && tabOrder.includes(parsed.activeTabId)
          ? parsed.activeTabId
          : (tabOrder[0] ?? null)
      groups.push({ id: parsed.id, tabOrder, activeTabId, recentTabIds })
    }
  }
  if (tabs.length === 0 || groups.length === 0) {
    return null
  }
  const rawActiveGroupId = nonEmptyString(raw.activeGroupId)
  const activeGroupId =
    rawActiveGroupId && seenGroupIds.has(rawActiveGroupId)
      ? rawActiveGroupId
      : (groups[0]?.id ?? null)
  const layout = parseLayoutNode(raw.layout)
  return {
    tabs,
    groups,
    activeGroupId,
    ...(layout ? { layout } : {})
  }
}

export function parseBotViewWindowPayload(raw: unknown): BotViewWindowPayload | null {
  if (!isPlainRecord(raw) || raw.v !== BOT_VIEW_PAYLOAD_VERSION || raw.kind !== 'bot-view') {
    return null
  }
  const activeBot =
    raw.activeBot !== undefined && raw.activeBot !== null ? parseBotViewTarget(raw.activeBot) : null
  const activeWorkspace =
    raw.activeWorkspace !== undefined && raw.activeWorkspace !== null
      ? parseWorkspaceRef(raw.activeWorkspace)
      : activeBot
        ? { hostId: activeBot.hostId, workspaceKey: activeBot.homeWorkspaceKey }
        : null
  const workspaces: Record<string, BotViewPersistedWorkspace> = {}
  if (isPlainRecord(raw.workspaces)) {
    for (const [workspaceKey, value] of Object.entries(raw.workspaces)) {
      if (workspaceKey.trim().length === 0) {
        continue
      }
      const parsed = parsePersistedWorkspace(value)
      if (parsed) {
        workspaces[workspaceKey] = parsed
      }
    }
  }
  return {
    v: BOT_VIEW_PAYLOAD_VERSION,
    kind: 'bot-view',
    activeBot,
    activeWorkspace,
    workspaces
  }
}

export function createInitialBotViewPayload(target: BotViewTarget): BotViewWindowPayload {
  return {
    v: BOT_VIEW_PAYLOAD_VERSION,
    kind: 'bot-view',
    activeBot: target,
    activeWorkspace: {
      hostId: target.hostId,
      workspaceKey: target.homeWorkspaceKey
    },
    workspaces: {}
  }
}
