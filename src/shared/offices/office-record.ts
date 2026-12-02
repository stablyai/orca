import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import { normalizeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'

/** How the office's Orca Bot takes part: not at all, planning with you, or handing work out itself. */
export type OfficeBotMode = 'off' | 'discuss' | 'delegate'

/** An agent that works in the office; a paused one keeps its place but gets no new work. */
export type OfficeMember = { agent: TuiAgent; enabled: boolean }

/**
 * The workspace and task group the office's sessions run in. The workspace's host is kept with its
 * id, since the same id can be listed on more than one host.
 */
export type OfficeRunsIn = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  taskGroupId?: string
}

/** A session a post started: one per member it went to, or the Orca Bot's lead session. */
export type OfficeSession = {
  sessionId: string
  agent: TuiAgent
  role: 'member' | 'bot'
  /** The workspace it runs in, kept so moving the office later still finds it. */
  worktreeId: string
  executionHostId?: ExecutionHostId
  startedAt: number
  /** Set when the agent opened in a terminal instead of a chat: its tab, which `sessionId` repeats. */
  terminalTabId?: string
}

export type OfficePost = {
  id: string
  text: string
  at: number
  sessions: OfficeSession[]
}

export type Office = {
  id: string
  name: string
  createdAt: number
  members: OfficeMember[]
  bot: { mode: OfficeBotMode; agent?: TuiAgent }
  runsIn: OfficeRunsIn | null
  posts: OfficePost[]
}

export const MAX_OFFICES = 24
export const MAX_OFFICE_MEMBERS = 12
export const MAX_OFFICE_POSTS = 200
export const MAX_OFFICE_NAME_LENGTH = 60
export const MAX_OFFICE_POST_LENGTH = 20_000
const MAX_ID_LENGTH = 512
const BOT_MODES: readonly OfficeBotMode[] = ['off', 'discuss', 'delegate']

export function isOfficeBotMode(value: unknown): value is OfficeBotMode {
  return BOT_MODES.some((mode) => mode === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

function hostOf(value: unknown): { executionHostId?: ExecutionHostId } {
  const executionHostId = typeof value === 'string' ? normalizeExecutionHostId(value) : null
  return executionHostId ? { executionHostId } : {}
}

function time(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** One line, trimmed and capped; empty when nothing usable is left. */
export function normalizeOfficeName(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_OFFICE_NAME_LENGTH)
    : ''
}

function normalizeMembers(value: unknown): OfficeMember[] {
  const seen = new Set<string>()
  const members: OfficeMember[] = []
  for (const raw of Array.isArray(value) ? value : []) {
    if (!isRecord(raw) || !isTuiAgent(raw.agent) || seen.has(raw.agent)) {
      continue
    }
    seen.add(raw.agent)
    members.push({ agent: raw.agent, enabled: raw.enabled !== false })
  }
  return members.slice(0, MAX_OFFICE_MEMBERS)
}

function normalizeSession(raw: unknown): OfficeSession | null {
  if (!isRecord(raw) || !isId(raw.sessionId) || !isTuiAgent(raw.agent) || !isId(raw.worktreeId)) {
    return null
  }
  return {
    sessionId: raw.sessionId,
    agent: raw.agent,
    role: raw.role === 'bot' ? 'bot' : 'member',
    worktreeId: raw.worktreeId,
    ...hostOf(raw.executionHostId),
    startedAt: time(raw.startedAt),
    ...(isId(raw.terminalTabId) ? { terminalTabId: raw.terminalTabId } : {})
  }
}

function normalizePosts(value: unknown): OfficePost[] {
  const posts: OfficePost[] = []
  for (const raw of Array.isArray(value) ? value : []) {
    if (!isRecord(raw) || !isId(raw.id) || typeof raw.text !== 'string') {
      continue
    }
    const sessions = (Array.isArray(raw.sessions) ? raw.sessions : [])
      .map(normalizeSession)
      .filter((session): session is OfficeSession => session !== null)
    posts.push({
      id: raw.id,
      text: raw.text.slice(0, MAX_OFFICE_POST_LENGTH),
      at: time(raw.at),
      sessions
    })
  }
  return posts.slice(-MAX_OFFICE_POSTS)
}

function normalizeRunsIn(value: unknown): OfficeRunsIn | null {
  if (!isRecord(value) || !isId(value.worktreeId)) {
    return null
  }
  return {
    worktreeId: value.worktreeId,
    ...hostOf(value.executionHostId),
    ...(isId(value.taskGroupId) ? { taskGroupId: value.taskGroupId } : {})
  }
}

export function normalizeOffice(raw: unknown): Office | null {
  if (!isRecord(raw) || !isId(raw.id)) {
    return null
  }
  const name = normalizeOfficeName(raw.name)
  if (!name) {
    return null
  }
  const bot = isRecord(raw.bot) ? raw.bot : {}
  const mode = BOT_MODES.find((candidate) => candidate === bot.mode) ?? 'off'
  return {
    id: raw.id,
    name,
    createdAt: time(raw.createdAt),
    members: normalizeMembers(raw.members),
    bot: { mode, ...(isTuiAgent(bot.agent) ? { agent: bot.agent } : {}) },
    runsIn: normalizeRunsIn(raw.runsIn),
    posts: normalizePosts(raw.posts)
  }
}

/** Saved offices as this build reads them: unreadable ones dropped, one per id, within the cap. */
export function normalizeOffices(value: unknown): Office[] {
  const seen = new Set<string>()
  const offices: Office[] = []
  for (const raw of Array.isArray(value) ? value : []) {
    const office = normalizeOffice(raw)
    if (office && !seen.has(office.id)) {
      seen.add(office.id)
      offices.push(office)
    }
  }
  return offices.slice(0, MAX_OFFICES)
}
