import type { Bot } from '../../bot-types'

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

type ListLimit = [saved: readonly unknown[] | undefined, longest: number]

const anyLonger = (lists: readonly ListLimit[]): boolean =>
  lists.some(([saved, longest]) => (saved?.length ?? 0) > longest)

// The limits are numbers: raising one now doesn't change what older builds read.

/** Whether older builds refuse the whole bot for a list this long. */
export function refusedByOlderBuilds(bot: Bot): boolean {
  return anyLonger([
    [bot.members, 200],
    [bot.slackApps, 8],
    [bot.linearWorkspaces, 8],
    [bot.github?.removedInstallationIds, 100],
    [bot.skillProjects, 20]
  ])
}

/** Whether older builds load the bot, but empty or cut a list this long. */
function cutByOlderBuilds(bot: Bot): boolean {
  return anyLonger([
    [bot.discordServers, 7],
    [bot.teamsCompanies, 8],
    [bot.telegramBots, 8],
    [bot.larkApps, 8],
    [bot.handedPairedWorkspaces, 50]
  ])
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
    const side =
      refusedByOlderBuilds(bot) || cutByOlderBuilds(bot)
        ? overLimits
        : BOT_AGENTS_OLDER_BUILDS_READ.has(bot.agent)
          ? readable
          : newer
    side.push(bot)
  }
  return { readable, newer, overLimits }
}
