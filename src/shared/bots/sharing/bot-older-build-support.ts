import type { Bot } from '../../bot-types'
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  BOT_MAX_MEMBERS,
  BOT_MAX_REMOVED_INSTALLATIONS,
  BOT_MAX_SKILL_PROJECTS
} from '../core/bot-record-schemas'

/** Agents the previous release's bot schema reads; it drops bots on any other agent when it loads. */
const BOT_AGENTS_OLDER_BUILDS_READ: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'grok',
  'opencode',
  'omp',
  'pi',
  'antigravity'
])

/** Whether a list is longer than older builds read; one that is loses them the whole bot. */
export function overOlderBuildLimits(bot: Bot): boolean {
  return (
    bot.members.length > BOT_MAX_MEMBERS ||
    (bot.slackApps?.length ?? 0) > BOT_MAX_CONNECTOR_WORKSPACES ||
    (bot.linearWorkspaces?.length ?? 0) > BOT_MAX_CONNECTOR_WORKSPACES ||
    (bot.github?.removedInstallationIds?.length ?? 0) > BOT_MAX_REMOVED_INSTALLATIONS ||
    (bot.skillProjects?.length ?? 0) > BOT_MAX_SKILL_PROJECTS
  )
}

/** Bots saved where an older build, after a rollback, cannot drop them: it ignores keys it does not know. */
export function splitBotsByOlderBuildSupport(bots: readonly Bot[]): {
  readable: Bot[]
  newer: Bot[]
  /** Apart from `newer`, which some older builds read and would drop these from. */
  overLimits: Bot[]
} {
  const readable: Bot[] = []
  const newer: Bot[] = []
  const overLimits: Bot[] = []
  for (const bot of bots) {
    const side = overOlderBuildLimits(bot)
      ? overLimits
      : BOT_AGENTS_OLDER_BUILDS_READ.has(bot.agent)
        ? readable
        : newer
    side.push(bot)
  }
  return { readable, newer, overLimits }
}
