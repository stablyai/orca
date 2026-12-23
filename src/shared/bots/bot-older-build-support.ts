import type { Bot } from '../bot-types'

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

export function botRequiresDaybreak(bot: Bot): boolean {
  return bot.agent === 'codex' && bot.launch?.options?.cyberAccessProgram === 'daybreakBlue'
}

/** Bots saved where an older build, after a rollback, cannot drop them: it ignores keys it does not know. */
export function splitBotsByOlderBuildSupport(bots: readonly Bot[]): {
  readable: Bot[]
  newer: Bot[]
} {
  const readable: Bot[] = []
  const newer: Bot[] = []
  for (const bot of bots) {
    const side =
      BOT_AGENTS_OLDER_BUILDS_READ.has(bot.agent) && !botRequiresDaybreak(bot) ? readable : newer
    side.push(bot)
  }
  return { readable, newer }
}
