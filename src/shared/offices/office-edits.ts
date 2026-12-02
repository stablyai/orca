import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  MAX_OFFICE_POST_LENGTH,
  MAX_OFFICE_POSTS,
  MAX_OFFICES,
  normalizeOffice,
  type Office,
  type OfficeBotMode,
  type OfficeMember,
  type OfficeRunsIn,
  type OfficeSession
} from './office-record'

/** What the New office dialog and the office's settings set. */
export type OfficeSettings = {
  name: string
  members: OfficeMember[]
  bot: { mode: OfficeBotMode; agent?: TuiAgent }
  runsIn: OfficeRunsIn | null
}

function replaceOffice(
  offices: Office[],
  officeId: string,
  update: (office: Office) => Office | null
): Office[] {
  const index = offices.findIndex((office) => office.id === officeId)
  if (index === -1) {
    return offices
  }
  const current = offices[index]
  const next = update(current)
  if (next === current) {
    return offices
  }
  const copy = [...offices]
  if (next) {
    copy[index] = next
  } else {
    copy.splice(index, 1)
  }
  return copy
}

/** Adds an office; the same list when its settings are unusable or the cap is reached. */
export function addOffice(
  offices: Office[],
  args: OfficeSettings & { id: string; createdAt: number }
): Office[] {
  if (offices.length >= MAX_OFFICES || offices.some((office) => office.id === args.id)) {
    return offices
  }
  const office = normalizeOffice({ ...args, posts: [] })
  return office ? [...offices, office] : offices
}

/** Applies new settings; an office keeps its posts and the sessions they started. */
export function updateOfficeSettings(
  offices: Office[],
  officeId: string,
  settings: OfficeSettings
): Office[] {
  return replaceOffice(
    offices,
    officeId,
    (office) => normalizeOffice({ ...office, ...settings }) ?? office
  )
}

export function setOfficeMemberEnabled(
  offices: Office[],
  officeId: string,
  agent: TuiAgent,
  enabled: boolean
): Office[] {
  return replaceOffice(offices, officeId, (office) => {
    const member = office.members.find((candidate) => candidate.agent === agent)
    if (!member || member.enabled === enabled) {
      return office
    }
    return {
      ...office,
      members: office.members.map((candidate) =>
        candidate.agent === agent ? { ...candidate, enabled } : candidate
      )
    }
  })
}

export function setOfficeBotMode(
  offices: Office[],
  officeId: string,
  mode: OfficeBotMode
): Office[] {
  return replaceOffice(offices, officeId, (office) =>
    office.bot.mode === mode ? office : { ...office, bot: { ...office.bot, mode } }
  )
}

export function removeOffice(offices: Office[], officeId: string): Office[] {
  return replaceOffice(offices, officeId, () => null)
}

/** Adds a post with no sessions yet; the oldest posts leave once the office holds the most it keeps. */
export function addOfficePost(
  offices: Office[],
  officeId: string,
  post: { id: string; text: string; at: number }
): Office[] {
  const text = post.text.trim().slice(0, MAX_OFFICE_POST_LENGTH)
  if (!text) {
    return offices
  }
  return replaceOffice(offices, officeId, (office) => ({
    ...office,
    posts: [...office.posts, { ...post, text, sessions: [] }].slice(-MAX_OFFICE_POSTS)
  }))
}

/** Records a session a post started; the same session is never listed twice. */
export function addOfficePostSession(
  offices: Office[],
  officeId: string,
  postId: string,
  session: OfficeSession
): Office[] {
  return replaceOffice(offices, officeId, (office) => {
    const post = office.posts.find((candidate) => candidate.id === postId)
    if (!post || post.sessions.some((existing) => existing.sessionId === session.sessionId)) {
      return office
    }
    return {
      ...office,
      posts: office.posts.map((candidate) =>
        candidate === post
          ? { ...candidate, sessions: [...candidate.sessions, session] }
          : candidate
      )
    }
  })
}

/** The office's sessions, newest first, each once. */
export function listOfficeSessions(office: Office): OfficeSession[] {
  const seen = new Set<string>()
  const sessions: OfficeSession[] = []
  for (const post of office.posts.toReversed()) {
    for (const session of post.sessions) {
      if (!seen.has(session.sessionId)) {
        seen.add(session.sessionId)
        sessions.push(session)
      }
    }
  }
  return sessions
}
