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

/** The longest lists older builds read, as numbers: raising a limit now doesn't change those builds. */
export function overOlderBuildLimits(bot: Bot): boolean {
  const lists: [saved: readonly unknown[] | undefined, longest: number][] = [
    // Longer loses them the whole bot.
    [bot.members, 200],
    [bot.slackApps, 8],
    [bot.linearWorkspaces, 8],
    [bot.github?.removedInstallationIds, 100],
    [bot.skillProjects, 20],
    // Longer loses them the list, or its end.
    [bot.discordServers, 7],
    [bot.teamsCompanies, 8],
    [bot.telegramBots, 8],
    [bot.larkApps, 8],
    [bot.handedPairedWorkspaces, 50]
  ]
  return lists.some(([saved, longest]) => (saved?.length ?? 0) > longest)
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
