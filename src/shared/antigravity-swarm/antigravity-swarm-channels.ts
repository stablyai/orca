// Pure Antigravity Swarm channel visibility, historical subscriptions, and unread counting
// mirroring Antigravity's swarm_board/channels.mjs.

import {
  mentionsIn,
  SWARM_ALL_CHANNELS,
  SWARM_MAIN_CHANNEL,
  type ActiveChannelPredicate
} from './antigravity-swarm-mentions'
import type {
  SwarmBoardChannel,
  SwarmBoardControlOp,
  SwarmBoardControlOpKind
} from './antigravity-swarm-types'

export {
  deriveSwarmBoard,
  extractPostedScreenshots,
  parseBoardTimeMs,
  SWARM_MAX_POSTED_FRAMES,
  SWARM_SCREENSHOT_CAPTION_MAX,
  type DerivedBoardMessages
} from './antigravity-swarm-board-derive'
export {
  channelMentions,
  mentionsIn,
  mentionsMember,
  mentionsOf,
  SWARM_ALL_CHANNELS,
  SWARM_MAIN_CHANNEL,
  type ActiveChannelPredicate
} from './antigravity-swarm-mentions'

const ALL_BY_ROLE = new Set(['coordinator', 'narrator', 'monitor'])
const ROLE_WORKER_NAME_RE = /^(?:narrator|monitor)(?:-\d+)?$/

export type RawSwarmBoardLine = {
  seq?: unknown
  agent?: unknown
  text?: unknown
  time?: unknown
  channel?: unknown
  control?: unknown
}

export type SwarmRoleMemberLike = {
  role?: string
  channels?: readonly string[] | null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function swarmRoleOf(name: string, member?: { role?: string } | null): string {
  const role = typeof member?.role === 'string' ? member.role : ''
  if (role && role !== 'worker') {
    return role
  }
  const match = /^(narrator|monitor)(?:-\d+)?$/.exec(name)
  return match ? match[1] : role
}

export function isSwarmRoleWorker(name: string, member?: { role?: string } | null): boolean {
  const role = swarmRoleOf(name, member)
  return Boolean(
    (role && role !== 'worker' && role !== 'coordinator') || ROLE_WORKER_NAME_RE.test(name)
  )
}

export function channelOfMessage(msg: { channel?: unknown } | null | undefined): string {
  return typeof msg?.channel === 'string' && msg.channel ? msg.channel : SWARM_MAIN_CHANNEL
}

function parseControlOpKind(value: unknown): SwarmBoardControlOpKind | null {
  if (
    value === 'create' ||
    value === 'archive' ||
    value === 'subscribe' ||
    value === 'unsubscribe'
  ) {
    return value
  }
  return null
}

function parseChannelMap(raw: unknown): Record<string, string[] | null> | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const out: Record<string, string[] | null> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (v === null) {
      out[k] = null
    } else if (Array.isArray(v)) {
      out[k] = v.filter((item): item is string => typeof item === 'string')
    }
  }
  return out
}

export function controlOfMessage(
  msg: { control?: unknown } | null | undefined
): SwarmBoardControlOp | null {
  const raw = msg?.control
  if (!isPlainRecord(raw)) {
    return null
  }
  const op = parseControlOpKind(raw.op)
  if (!op) {
    return null
  }
  const channel = typeof raw.channel === 'string' ? raw.channel : ''
  const out: SwarmBoardControlOp = { op, channel }
  if (typeof raw.topic === 'string') {
    out.topic = raw.topic
  }
  if (Array.isArray(raw.members)) {
    out.members = raw.members.filter((m): m is string => typeof m === 'string')
  }
  const prev = parseChannelMap(raw.prev)
  if (prev) {
    out.prev = prev
  }
  const next = parseChannelMap(raw.next)
  if (next) {
    out.next = next
  }
  return out
}

export function effectiveChannels(
  role: string,
  set: readonly string[] | null | undefined,
  name: string
): string[] {
  if (Array.isArray(set)) {
    return [...set]
  }
  if (ALL_BY_ROLE.has(role)) {
    return [SWARM_ALL_CHANNELS]
  }
  if ((!role || role === 'worker') && ROLE_WORKER_NAME_RE.test(name)) {
    return [SWARM_ALL_CHANNELS]
  }
  return []
}

function touchesMember(msg: RawSwarmBoardLine, name: string): boolean {
  const control = controlOfMessage(msg)
  return (
    control !== null &&
    (control.op === 'subscribe' || control.op === 'unsubscribe') &&
    Array.isArray(control.members) &&
    control.members.includes(name)
  )
}

function storedSetFromMap(
  map: Record<string, string[] | null> | undefined,
  name: string
): string[] | null {
  if (!map || !Object.hasOwn(map, name)) {
    return null
  }
  const value = map[name]
  return Array.isArray(value) ? [...value] : null
}

/** Member's stored channel set (null = role default) in force at each ascending message. */
export function channelsAt(
  name: string,
  current: readonly string[] | null | undefined,
  msgs: readonly RawSwarmBoardLine[]
): (string[] | null)[] {
  let set: string[] | null = Array.isArray(current) ? [...current] : null
  const first = msgs.find((m) => touchesMember(m, name))
  if (first) {
    set = storedSetFromMap(controlOfMessage(first)?.prev, name)
  }
  return msgs.map((m) => {
    if (touchesMember(m, name)) {
      set = storedSetFromMap(controlOfMessage(m)?.next, name)
    }
    return set
  })
}

/** Per-message active-channel predicate rebuilt from the head registry and create/archive controls. */
export function activeAt(
  registry: readonly Pick<SwarmBoardChannel, 'name' | 'archived'>[],
  msgs: readonly RawSwarmBoardLine[]
): (ActiveChannelPredicate | null)[] {
  const reg = new Map(registry.map((c) => [c.name, c]))
  if (reg.size === 0) {
    return msgs.map(() => null)
  }
  const created = new Map<string, number>()
  const archived = new Map<string, number>()
  for (const m of msgs) {
    const control = controlOfMessage(m)
    const seq = Number(m.seq) || 0
    if (control?.op === 'create') {
      created.set(control.channel, seq)
    } else if (control?.op === 'archive') {
      archived.set(control.channel, seq)
    }
  }
  return msgs.map((m) => {
    const seq = Number(m.seq) || 0
    return (channel: string) => {
      const entry = reg.get(channel)
      if (!entry) {
        return false
      }
      const createdSeq = created.get(channel)
      if (createdSeq !== undefined && seq < createdSeq) {
        return false
      }
      if (entry.archived) {
        const archivedSeq = archived.get(channel)
        return archivedSeq !== undefined && seq < archivedSeq
      }
      return true
    }
  })
}

export function seesIn(
  name: string,
  set: readonly string[],
  msg: RawSwarmBoardLine,
  active: ActiveChannelPredicate | null
): boolean {
  const ch = channelOfMessage(msg)
  if (ch === SWARM_MAIN_CHANNEL || msg.agent === name) {
    return true
  }
  if (set.includes(SWARM_ALL_CHANNELS) || set.includes(ch)) {
    return true
  }
  return mentionsIn(typeof msg.text === 'string' ? msg.text : '', name, set, active)
}

export function countsUnread(msg: RawSwarmBoardLine): boolean {
  return controlOfMessage(msg) === null
}

export function memberChannelView(
  name: string,
  role: string,
  current: readonly string[] | null | undefined,
  msgs: readonly RawSwarmBoardLine[],
  registry: readonly Pick<SwarmBoardChannel, 'name' | 'archived'>[]
): { visible: boolean[]; unread: boolean[] } {
  const sets = channelsAt(name, current, msgs)
  const active = activeAt(registry, msgs)
  const visible = msgs.map((m, i) =>
    seesIn(name, effectiveChannels(role, sets[i], name), m, active[i])
  )
  return { visible, unread: msgs.map((m, i) => visible[i] && countsUnread(m)) }
}

export function buildChannelRegistry(msgs: readonly RawSwarmBoardLine[]): SwarmBoardChannel[] {
  const byName = new Map<string, SwarmBoardChannel>()
  for (const m of msgs) {
    const control = controlOfMessage(m)
    if (!control || !control.channel) {
      continue
    }
    if (control.op === 'create' && !byName.has(control.channel)) {
      byName.set(control.channel, {
        name: control.channel,
        topic: control.topic ?? '',
        createdBy: typeof m.agent === 'string' ? m.agent : '',
        archived: false
      })
    } else if (control.op === 'archive') {
      const existing = byName.get(control.channel) ?? {
        name: control.channel,
        topic: '',
        createdBy: '',
        archived: false
      }
      existing.archived = true
      byName.set(control.channel, existing)
    }
  }
  return [...byName.values()]
}

export function currentChannelsOf(
  name: string,
  stored: readonly string[] | null | undefined,
  msgs: readonly RawSwarmBoardLine[]
): string[] | null {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (touchesMember(msgs[i], name)) {
      return storedSetFromMap(controlOfMessage(msgs[i])?.next, name)
    }
  }
  return Array.isArray(stored) ? [...stored] : null
}

export function visibleUnreadCount(
  name: string,
  role: string,
  current: readonly string[] | null | undefined,
  msgs: readonly RawSwarmBoardLine[],
  lastReadSeq: number,
  registry: readonly Pick<SwarmBoardChannel, 'name' | 'archived'>[]
): number {
  const { unread } = memberChannelView(name, role, current, msgs, registry)
  let count = 0
  for (let i = 0; i < msgs.length; i += 1) {
    if (unread[i] && (Number(msgs[i].seq) || 0) > lastReadSeq) {
      count += 1
    }
  }
  return count
}
