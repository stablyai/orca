// Derived Swarm board projection: normalized messages, channel registry, @mention graph edges,
// per-member post stats, and worker-only Screenshot: extraction.

import {
  activeAt,
  buildChannelRegistry,
  channelMentions,
  channelOfMessage,
  channelsAt,
  controlOfMessage,
  currentChannelsOf,
  effectiveChannels,
  isSwarmRoleWorker,
  mentionsOf,
  SWARM_ALL_CHANNELS,
  SWARM_MAIN_CHANNEL,
  type ActiveChannelPredicate,
  type RawSwarmBoardLine,
  type SwarmRoleMemberLike
} from './antigravity-swarm-channels'
import type {
  SwarmBoardChannel,
  SwarmBoardMessage,
  SwarmGraphEdge,
  SwarmScreenshotRef
} from './antigravity-swarm-types'

export const SWARM_MAX_POSTED_FRAMES = 24
export const SWARM_SCREENSHOT_CAPTION_MAX = 80

// Matches `Screenshot: /abs/path.png | optional caption` or Windows `C:\path.png` (workers only).
const SCREENSHOT_RE =
  /^\s*(?:[-*]\s*)?screenshot:\s*`?((?:\/|[A-Za-z]:[\\/])[^\s`|]+\.(?:png|jpe?g|webp))`?\s*(?:\|\s*(.+?))?\s*$/gim

/** Extracts `Screenshot: <abs path> | <caption>` from task-worker posts only (deduped, max 24). */
export function extractPostedScreenshots(
  rosterMembers: Readonly<Record<string, SwarmRoleMemberLike>>,
  msgs: readonly RawSwarmBoardLine[],
  maxFrames = SWARM_MAX_POSTED_FRAMES
): SwarmScreenshotRef[] {
  const byPath = new Map<string, SwarmScreenshotRef>()
  for (const msg of msgs) {
    if (controlOfMessage(msg) !== null) {
      continue
    }
    const agent = typeof msg.agent === 'string' ? msg.agent : ''
    const who = Object.hasOwn(rosterMembers, agent) ? rosterMembers[agent] : undefined
    if (!who || who.role === 'coordinator' || isSwarmRoleWorker(agent, who)) {
      continue
    }
    const text = typeof msg.text === 'string' ? msg.text : ''
    const seq = Number(msg.seq) || 0
    for (const match of text.matchAll(SCREENSHOT_RE)) {
      const path = match[1]
      const caption = (match[2] ?? '').trim().slice(0, SWARM_SCREENSHOT_CAPTION_MAX)
      byPath.delete(path)
      byPath.set(path, { path, seq, caption })
    }
  }
  return [...byPath.values()].slice(-maxFrames)
}

export function parseBoardTimeMs(time: string): number | null {
  if (!time) {
    return null
  }
  const ms = Date.parse(time.replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}

export type DerivedBoardMessages = {
  messages: SwarmBoardMessage[]
  channels: SwarmBoardChannel[]
  edges: SwarmGraphEdge[]
  frames: SwarmScreenshotRef[]
  postsByAgent: Map<
    string,
    { posts: number; lastPostSeq: number; lastPostTime: string; lastPostTs: number | null }
  >
  nonControlCount: number
  firstPostTs: number | null
  channelCounts: Record<string, number>
}

/** Derives normalized messages, channel registry, @mention graph edges, post stats, and worker screenshots. */
export function deriveSwarmBoard(
  rosterMembers: Readonly<Record<string, SwarmRoleMemberLike>>,
  rawMsgs: readonly RawSwarmBoardLine[]
): DerivedBoardMessages {
  const names = Object.keys(rosterMembers)
  const channels = buildChannelRegistry(rawMsgs)
  const hasChannelMentions =
    channels.length > 0 && rawMsgs.some((m) => typeof m.text === 'string' && m.text.includes('@#'))

  let activePreds: (ActiveChannelPredicate | null)[] | null = null
  let memberSets: Map<string, string[][]> | null = null
  if (hasChannelMentions) {
    activePreds = activeAt(channels, rawMsgs)
    memberSets = new Map(
      names.map((n) => {
        const m = rosterMembers[n]
        const role = typeof m?.role === 'string' ? m.role : ''
        const current = currentChannelsOf(n, m?.channels ?? null, rawMsgs)
        return [n, channelsAt(n, current, rawMsgs).map((set) => effectiveChannels(role, set, n))]
      })
    )
  }

  const messages: SwarmBoardMessage[] = []
  const postsByAgent = new Map<
    string,
    { posts: number; lastPostSeq: number; lastPostTime: string; lastPostTs: number | null }
  >()
  const edgeMap = new Map<string, SwarmGraphEdge>()
  const channelCounts: Record<string, number> = {}
  let nonControlCount = 0
  let firstPostTs: number | null = null

  for (let i = 0; i < rawMsgs.length; i += 1) {
    const raw = rawMsgs[i]
    const seq = Number(raw.seq) || 0
    const agent = typeof raw.agent === 'string' ? raw.agent : ''
    const text = typeof raw.text === 'string' ? raw.text : ''
    const time = typeof raw.time === 'string' ? raw.time : ''
    const ts = parseBoardTimeMs(time)
    const channel = channelOfMessage(raw)
    const control = controlOfMessage(raw)
    channelCounts[channel] = (channelCounts[channel] ?? 0) + 1

    if (control) {
      messages.push({
        seq,
        agent,
        text,
        time,
        ts,
        mentions: [],
        all: false,
        ...(channel !== SWARM_MAIN_CHANNEL ? { channel } : {}),
        control
      })
      continue
    }

    nonControlCount += 1
    if (firstPostTs === null && ts !== null) {
      firstPostTs = ts
    }
    const { mentions, all } = mentionsOf(text, names)

    let matchedChannels: string[] | undefined
    let viaChannel: string[] | undefined
    if (activePreds && memberSets) {
      const activePred = activePreds[i]
      const chans = channelMentions(text).filter(
        (c) => c !== SWARM_MAIN_CHANNEL && Boolean(activePred?.(c))
      )
      if (chans.length > 0) {
        matchedChannels = chans
        viaChannel = names.filter((n) => {
          if (n === agent || mentions.includes(n)) {
            return false
          }
          const set = memberSets.get(n)?.[i] ?? []
          return set.includes(SWARM_ALL_CHANNELS) || chans.some((c) => set.includes(c))
        })
      }
    }

    const prevPost = postsByAgent.get(agent) ?? {
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: '',
      lastPostTs: null
    }
    postsByAgent.set(agent, {
      posts: prevPost.posts + 1,
      lastPostSeq: seq,
      lastPostTime: time,
      lastPostTs: ts
    })

    if (!isSwarmRoleWorker(agent, rosterMembers[agent])) {
      const direct = new Set<string>([...mentions, ...(viaChannel ?? [])])
      const targets = new Set<string>(all ? names : mentions)
      for (const target of direct) {
        targets.add(target)
      }
      targets.delete(agent)
      for (const to of targets) {
        if (isSwarmRoleWorker(to, rosterMembers[to])) {
          continue
        }
        const key = `${agent}\0${to}`
        const edge = edgeMap.get(key) ?? { from: agent, to, count: 0, direct: 0, viaAll: 0 }
        edge.count += 1
        if (direct.has(to)) {
          edge.direct += 1
        } else {
          edge.viaAll += 1
        }
        edgeMap.set(key, edge)
      }
    }

    messages.push({
      seq,
      agent,
      text,
      time,
      ts,
      mentions,
      all,
      ...(channel !== SWARM_MAIN_CHANNEL ? { channel } : {}),
      ...(matchedChannels ? { channelMentions: matchedChannels, viaChannel } : {})
    })
  }

  return {
    messages,
    channels,
    edges: [...edgeMap.values()],
    frames: extractPostedScreenshots(rosterMembers, rawMsgs),
    postsByAgent,
    nonControlCount,
    firstPostTs,
    channelCounts
  }
}
