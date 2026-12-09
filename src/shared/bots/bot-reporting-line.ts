// Who each bot reports to on one host: `reportsTo` names another bot there, and none means its owner.
// Writes keep the lines one level deep; reads show a stored cycle or unknown id as a top-level bot.

/** Why a new manager is refused; also the `bots.update` error codes. */
export const BOT_REPORTS_TO_CYCLE = 'bot_reports_to_cycle'
export const BOT_REPORTS_TO_UNKNOWN = 'bot_reports_to_unknown'

export type ReportingBot = { id: string; reportsTo?: string }

/** One bot's new manager; none is its owner. */
export type BotReportsToChange = { id: string; reportsTo: string | undefined }

export type BotReportsToPlan =
  /** `reportsTo` is what the bot saves; `moved` are its own reports, filed under the same manager. */
  | { ok: true; reportsTo: string | undefined; moved: BotReportsToChange[] }
  | { ok: false; code: typeof BOT_REPORTS_TO_CYCLE | typeof BOT_REPORTS_TO_UNKNOWN }

export type BotReportingNode<B> = { bot: B; reports: BotReportingNode<B>[] }

function byId<B extends ReportingBot>(bots: readonly B[]): Map<string, B> {
  return new Map(bots.map((bot) => [bot.id, bot]))
}

function chainFrom<B extends ReportingBot>(bots: ReadonlyMap<string, B>, botId: string): string[] {
  const chain: string[] = []
  const seen = new Set([botId])
  let next = bots.get(botId)?.reportsTo
  while (next !== undefined && bots.has(next) && !seen.has(next)) {
    chain.push(next)
    seen.add(next)
    next = bots.get(next)?.reportsTo
  }
  return chain
}

/** The bots above `botId`, nearest first. Ends at an unknown id or a repeat, so it always returns. */
export function botManagerChain(bots: readonly ReportingBot[], botId: string): string[] {
  return chainFrom(byId(bots), botId)
}

function onCycle(bots: ReadonlyMap<string, ReportingBot>, botId: string): boolean {
  const seen = new Set<string>()
  let next = bots.get(botId)?.reportsTo
  while (next !== undefined && bots.has(next) && !seen.has(next)) {
    if (next === botId) {
      return true
    }
    seen.add(next)
    next = bots.get(next)?.reportsTo
  }
  return false
}

/** Each bot's manager as a read shows it: none for an unknown id or a bot on a cycle. */
export function botManagers<B extends ReportingBot>(bots: readonly B[]): Map<string, B> {
  const known = byId(bots)
  const managers = new Map<string, B>()
  for (const bot of bots) {
    const manager = bot.reportsTo === undefined ? undefined : known.get(bot.reportsTo)
    if (manager && !onCycle(known, bot.id)) {
      managers.set(bot.id, manager)
    }
  }
  return managers
}

/** The host's bots as a forest, top-level bots first, each list in the order given. */
export function buildBotReportingTree<B extends ReportingBot>(
  bots: readonly B[]
): BotReportingNode<B>[] {
  const managers = botManagers(bots)
  const nodes = new Map<string, BotReportingNode<B>>(
    bots.map((bot) => [bot.id, { bot, reports: [] }])
  )
  const roots: BotReportingNode<B>[] = []
  for (const bot of bots) {
    const node = nodes.get(bot.id)!
    const manager = managers.get(bot.id)
    ;(manager ? nodes.get(manager.id)!.reports : roots).push(node)
  }
  return roots
}

/** What saving `managerId` (null: the owner) as `botId`'s manager changes. A manager that reports to
 *  another bot stands for the top of its line, and the bot's own reports follow it there. */
export function planBotReportsTo(
  bots: readonly ReportingBot[],
  botId: string,
  managerId: string | null
): BotReportsToPlan {
  if (managerId === null) {
    return { ok: true, reportsTo: undefined, moved: [] }
  }
  const known = byId(bots)
  if (managerId === botId) {
    return { ok: false, code: BOT_REPORTS_TO_CYCLE }
  }
  if (!known.has(managerId)) {
    return { ok: false, code: BOT_REPORTS_TO_UNKNOWN }
  }
  const line = [managerId, ...chainFrom(known, managerId)]
  if (line.includes(botId)) {
    return { ok: false, code: BOT_REPORTS_TO_CYCLE }
  }
  const top = line.at(-1) ?? managerId
  const moved = bots
    .filter((bot) => bot.id !== botId && chainFrom(known, bot.id).includes(botId))
    .map((bot) => ({ id: bot.id, reportsTo: top }))
  return { ok: true, reportsTo: top, moved }
}

/** A deleted bot's reports move up to its manager, or to the owner when that would loop. */
export function planBotReportsAfterDelete(
  bots: readonly ReportingBot[],
  deletedId: string
): BotReportsToChange[] {
  const remaining = byId(bots.filter((bot) => bot.id !== deletedId))
  const above = bots.find((bot) => bot.id === deletedId)?.reportsTo
  const manager = above !== undefined && remaining.has(above) ? above : undefined
  return [...remaining.values()]
    .filter((bot) => bot.reportsTo === deletedId)
    .map((bot) => ({
      id: bot.id,
      reportsTo:
        manager === undefined ||
        manager === bot.id ||
        chainFrom(remaining, manager).includes(bot.id)
          ? undefined
          : manager
    }))
}
