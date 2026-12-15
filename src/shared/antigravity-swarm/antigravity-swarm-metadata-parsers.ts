// Pure parsers for Antigravity Swarm metadata files: swarm.json (<= 4 KB), members.json, plan.json (<= 64 KB).

import { isSwarmRoleWorker, swarmRoleOf } from './antigravity-swarm-channels'
import type {
  SwarmMemberOwner,
  SwarmPlan,
  SwarmPlanGoal,
  SwarmPlanThread,
  SwarmSourceAnchor
} from './antigravity-swarm-types'

export const SWARM_ANCHOR_MAX_BYTES = 4 * 1024
export const SWARM_PLAN_MAX_BYTES = 64 * 1024
export const SWARM_MEMBERS_MAX_BYTES = 512 * 1024

const NARRATOR_RE = /^narrator(?:-(\d+))?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value === 'string') {
    return value.slice(0, maxLen).trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen).trim()
  }
  return ''
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function recordList(value: unknown, maxLen: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return []
  }
  const out: Record<string, unknown>[] = []
  for (const item of value) {
    if (out.length >= maxLen) {
      break
    }
    if (isRecord(item)) {
      out.push(item)
    }
  }
  return out
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

export function localSwarmSourceAnchor(swarmId: string): SwarmSourceAnchor {
  return { backend: 'local', swarmId, db: '', isLocal: true }
}

/** Parses swarm.json (<= 4 KB) into a local vs remote-board anchor descriptor. */
export function parseSwarmAnchor(text: string, fallbackSwarmId = ''): SwarmSourceAnchor | null {
  if (utf8ByteLength(text) > SWARM_ANCHOR_MAX_BYTES) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw)) {
    return null
  }
  const backend =
    typeof raw.backend === 'string' && raw.backend.trim() ? raw.backend.trim() : 'local'
  const swarmId =
    typeof raw.swarm_id === 'string' && raw.swarm_id.trim() ? raw.swarm_id.trim() : fallbackSwarmId
  const db = typeof raw.db === 'string' ? raw.db.trim() : ''
  return { backend, swarmId, db, isLocal: backend === 'local' }
}

export type ParsedSwarmRosterMember = {
  name: string
  conversationId: string
  model: string
  appliedModel?: string
  desiredModel?: string
  role: string
  storedRole: string
  roleWorker: boolean
  narratorRank: number
  wakeMode: string
  phase?: string
  desiredState?: string
  waitSince: number
  lastReadSeq: number
  lastNudgedSeq: number
  lastParkBlockedSeq: number
  killed: boolean
  channels: string[] | null
  workspaceMode?: string
  workspace?: string
  owner: SwarmMemberOwner | null
  updatedAt?: string
}

export type ParsedSwarmRoster = {
  title: string
  members: Record<string, ParsedSwarmRosterMember>
}

export function narratorRankOf(name: string, role: string): number {
  if (role !== 'narrator') {
    return -1
  }
  const match = NARRATOR_RE.exec(name) ?? /-(\d+)$/.exec(name)
  return match?.[1] ? Number(match[1]) : 1
}

function parseOwner(raw: Record<string, unknown>): SwarmMemberOwner | null {
  const label = typeof raw.owner_label === 'string' ? raw.owner_label.slice(0, 32).trim() : ''
  if (!label) {
    return null
  }
  const kind = raw.owner_kind === 'AGENT' ? 'AGENT' : raw.owner_kind === 'HUMAN' ? 'HUMAN' : ''
  return { label, kind }
}

/** Parses Antigravity's members.json roster with full field coverage and role-worker detection. */
export function parseSwarmMembers(text: string): ParsedSwarmRoster | null {
  if (utf8ByteLength(text) > SWARM_MEMBERS_MAX_BYTES) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw)) {
    return null
  }
  const title = typeof raw.title === 'string' ? raw.title : ''
  const rawMembers = isRecord(raw.members) ? raw.members : {}
  const members: Record<string, ParsedSwarmRosterMember> = {}
  for (const [name, entry] of Object.entries(rawMembers)) {
    if (!isRecord(entry)) {
      continue
    }
    const storedRole = typeof entry.role === 'string' ? entry.role : ''
    const role = swarmRoleOf(name, { role: storedRole })
    const phase = typeof entry.phase === 'string' && entry.phase ? entry.phase : undefined
    const desiredState =
      typeof entry.desired_state === 'string' && entry.desired_state
        ? entry.desired_state
        : undefined
    const appliedModel =
      typeof entry.applied_model === 'string' && entry.applied_model
        ? entry.applied_model
        : undefined
    const desiredModel =
      typeof entry.desired_model === 'string' && entry.desired_model
        ? entry.desired_model
        : undefined
    const model =
      (typeof entry.model === 'string' ? entry.model : '') || appliedModel || desiredModel || ''
    const channels = Array.isArray(entry.channels)
      ? entry.channels.filter((c): c is string => typeof c === 'string')
      : null
    const workspaceMode =
      typeof entry.workspace_mode === 'string' && entry.workspace_mode
        ? entry.workspace_mode
        : undefined
    const workspace =
      typeof entry.workspace === 'string' && entry.workspace ? entry.workspace : undefined
    const updatedAt =
      typeof entry.updated_at === 'string' && entry.updated_at ? entry.updated_at : undefined

    members[name] = {
      name,
      conversationId: typeof entry.conversation_id === 'string' ? entry.conversation_id.trim() : '',
      model,
      ...(appliedModel ? { appliedModel } : {}),
      ...(desiredModel ? { desiredModel } : {}),
      role,
      storedRole,
      roleWorker: isSwarmRoleWorker(name, { role: storedRole }),
      narratorRank: narratorRankOf(name, role),
      wakeMode: typeof entry.wake_mode === 'string' ? entry.wake_mode : '',
      ...(phase ? { phase } : {}),
      ...(desiredState ? { desiredState } : {}),
      waitSince: nonNegativeNumber(entry.wait_since),
      lastReadSeq: nonNegativeNumber(entry.last_read_seq),
      lastNudgedSeq: nonNegativeNumber(entry.last_nudged_seq),
      lastParkBlockedSeq: nonNegativeNumber(entry.last_park_blocked_seq),
      killed: Boolean(
        entry.killed ||
        (phase ?? '').toUpperCase() === 'KILLED' ||
        (desiredState ?? '').toUpperCase() === 'KILLED'
      ),
      channels,
      ...(workspaceMode ? { workspaceMode } : {}),
      ...(workspace ? { workspace } : {}),
      owner: parseOwner(entry),
      ...(updatedAt ? { updatedAt } : {})
    }
  }
  return { title, members }
}

/** Parses coordinator plan.json (<= 64 KB). */
export function parseSwarmPlan(text: string): SwarmPlan | null {
  if (utf8ByteLength(text) > SWARM_PLAN_MAX_BYTES) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw)) {
    return null
  }
  let goal: SwarmPlanGoal | null = null
  if (isRecord(raw.goal)) {
    const title = clampString(raw.goal.title, 200)
    const line = clampString(raw.goal.line, 300)
    if (title || line) {
      goal = { title, line }
    }
  }
  const tasks: Record<string, string> = {}
  if (isRecord(raw.tasks)) {
    let count = 0
    for (const [k, v] of Object.entries(raw.tasks)) {
      if (count >= 100) {
        break
      }
      const key = clampString(k, 80)
      const val = clampString(v, 200)
      if (key && val) {
        tasks[key] = val
        count += 1
      }
    }
  }
  const threads: SwarmPlanThread[] = []
  for (const item of recordList(raw.threads, 24)) {
    const title = clampString(item.title, 160)
    if (!title) {
      continue
    }
    const id = clampString(item.id, 40) || `t${threads.length}`
    const threadGoal = clampString(item.goal, 300)
    const threadTasks = Array.isArray(item.tasks)
      ? item.tasks
          .slice(0, 40)
          .map((t) => clampString(t, 80))
          .filter(Boolean)
      : []
    threads.push({ id, title, goal: threadGoal, tasks: threadTasks })
  }
  return { goal, tasks, threads }
}
