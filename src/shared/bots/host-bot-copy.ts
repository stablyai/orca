// The coordinator's copy of a fleet host's bot: what it was and what its runs did, kept so the owner
// can still read it, delete it or bring it back once that host is gone.
import { isSettableBotAvatar } from '../bot-avatar'
import { BotAvatarColorSchema } from './avatars/bot-avatar-color'
import type { BotAgent } from '../bot-types'
import type { BotCreateParams } from '../rpc-contract/bots-params'
import { BOT_PURPOSE_MAX_LENGTH } from './create/bot-proposal'
import { BOT_NAME_MAX_LENGTH } from './core/bot-record-schemas'

/** Runs kept per bot, newest first. */
export const HOST_BOT_COPY_RUNS_KEPT = 20
/** Characters kept of a run's result. */
export const HOST_BOT_COPY_SUMMARY_MAX = 2_000

export type HostBotCopyAutomation = {
  id: string
  name: string
  prompt: string
  enabled: boolean
  /** null: it runs on events, not a schedule. */
  rrule: string | null
  timezone: string | null
}

export type HostBotCopyRun = {
  id: string
  automationId: string
  title: string
  status: string
  /** When it ran (or was due), ms. */
  at: number
  /** The start of its result, as the host kept it. */
  summary: string | null
  error: string | null
}

export type HostBotCopyDefinition = {
  name: string
  agent: BotAgent
  /** SOUL.md's first paragraph, as the host's roster reads it. */
  specialty: string | null
  paused: boolean
  avatar: string | null
  avatarColor: string | null
  automations: HostBotCopyAutomation[]
}

export type HostBotCopy = {
  environmentId: string
  /** The host's name when last read. */
  hostName: string
  botId: string
  definition: HostBotCopyDefinition
  runs: HostBotCopyRun[]
  /** ms */
  copiedAt: number
  /** false: an older host answered its roster only, so automations and runs may be missing. */
  complete: boolean
}

/** One host's copied bots, as the history view lists them. */
export type HostBotCopyHost = {
  environmentId: string
  hostName: string
  /** No longer paired with this coordinator. */
  gone: boolean
  bots: HostBotCopy[]
}

const SEED_AUTOMATIONS_MAX = 3
const SEED_LINE_MAX = 200
/** The most kept of a copied bot's purpose: SOUL.md's first paragraph, as rosters cut it. */
export const HOST_BOT_COPY_SPECIALTY_MAX = 300

/** A host's text as one plain line: no control characters (they would forge the structure of the
 *  files it is seeded into), single spaces, at most `max` characters; '' when nothing is left. */
export function hostBotCopyLine(text: string | null | undefined, max: number): string {
  const line = (text ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

function seedLine(automation: HostBotCopyAutomation): string {
  const name = hostBotCopyLine(automation.name, SEED_LINE_MAX)
  const firstLine = hostBotCopyLine(automation.prompt.split('\n')[0], SEED_LINE_MAX)
  return hostBotCopyLine(firstLine ? `${name}: ${firstLine}` : name, SEED_LINE_MAX)
}

/** `bots.create` for a copy brought back: its name, agent, look and purpose; its first turn offers
 *  to set up its automations again, since their projects and schedules belonged to the gone host.
 *  Every line is cleaned here too, so a row saved before cleaning seeds nothing raw. */
export function hostBotCopyCreateParams(copy: Pick<HostBotCopy, 'definition'>): BotCreateParams {
  const { definition } = copy
  const name = hostBotCopyLine(definition.name, BOT_NAME_MAX_LENGTH)
  const automations = definition.automations
    .slice(0, SEED_AUTOMATIONS_MAX)
    .map(seedLine)
    .filter(Boolean)
  const purpose = hostBotCopyLine(definition.specialty, HOST_BOT_COPY_SPECIALTY_MAX)
  return {
    name,
    agent: definition.agent,
    ...(definition.avatar && isSettableBotAvatar(definition.avatar)
      ? { avatar: definition.avatar }
      : {}),
    ...(definition.avatarColor && BotAvatarColorSchema.safeParse(definition.avatarColor).success
      ? { avatarColor: definition.avatarColor }
      : {}),
    ...(purpose || automations.length > 0
      ? {
          seed: {
            purpose: (purpose || name).slice(0, BOT_PURPOSE_MAX_LENGTH),
            ...(automations.length > 0 ? { automations } : {})
          }
        }
      : {})
  }
}

export type HostBotCopyRunOutcome = 'done' | 'failed' | 'skipped' | 'unfinished'

/** How a copied run ended, in the few words the history view shows. A run still going when the
 *  host went away never finished. */
export function hostBotCopyRunOutcome(status: string): HostBotCopyRunOutcome {
  if (status === 'completed') {
    return 'done'
  }
  if (status === 'dispatch_failed') {
    return 'failed'
  }
  return status.startsWith('skipped_') ? 'skipped' : 'unfinished'
}
