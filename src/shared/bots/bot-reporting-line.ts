// Who each bot reports to on one host: `reportsTo` names another bot there, and none means its owner.
// Writes keep the lines one level deep; reads show a stored cycle or unknown id as a top-level bot.
// A write never files a bot under such a damaged line: it refuses, and the line is left as saved.

/** Why a new manager is refused; also the `bots.update` error codes. */
export const BOT_REPORTS_TO_CYCLE = 'bot_reports_to_cycle'
export const BOT_REPORTS_TO_UNKNOWN = 'bot_reports_to_unknown'

/** The longest bot id a `reportsTo` holds, in a saved record and in `bots.update`. */
export const BOT_REPORTS_TO_MAX_LENGTH = 256

/** Whether `bots.update` takes this bot id as a manager. A record may hold a bot with a longer id. */
export function isBotReportsToId(id: string): boolean {
  return id.length >= 1 && id.length <= BOT_REPORTS_TO_MAX_LENGTH
}

export type ReportingBot = { id: string; reportsTo?: string }

/** One bot's new manager; none is its owner. */
export type BotReportsToChange = { id: string; reportsTo: string | undefined }

export type BotReportsToPlan =
  /** `reportsTo` is what the bot saves; `moved` are its own reports, filed under the same manager. */
  | { ok: true; reportsTo: string | undefined; moved: BotReportsToChange[] }
  | { ok: false; code: BotReportsToRefusal }

export type BotReportingNode<B> = { bot: B; reports: BotReportingNode<B>[] }

function byId<B extends ReportingBot>(bots: readonly B[]): Map<string, B> {
  return new Map(bots.map((bot) => [bot.id, bot]))
}

type BotReportsToRefusal = typeof BOT_REPORTS_TO_CYCLE | typeof BOT_REPORTS_TO_UNKNOWN

/** The saved bots above one bot, nearest first, and what stops that line short of the owner, if anything. */
export type BotReportingLine = { above: string[]; damage: BotReportsToRefusal | null }

function lineFrom<B extends ReportingBot>(
  bots: ReadonlyMap<string, B>,
  botId: string
): BotReportingLine {
  const above: string[] = []
  const seen = new Set([botId])
  let next = bots.get(botId)?.reportsTo
  while (next !== undefined) {
    if (!bots.has(next)) {
      return { above, damage: BOT_REPORTS_TO_UNKNOWN }
    }
    if (seen.has(next)) {
      return { above, damage: BOT_REPORTS_TO_CYCLE }
    }
    above.push(next)
    seen.add(next)
    next = bots.get(next)?.reportsTo
  }
  return { above, damage: null }
}

function chainFrom<B extends ReportingBot>(bots: ReadonlyMap<string, B>, botId: string): string[] {
  return lineFrom(bots, botId).above
}

/** The line above `botId` as saved. Ends at an unknown id or a repeat, so it always returns. */
export function botReportingLine(bots: readonly ReportingBot[], botId: string): BotReportingLine {
  return lineFrom(byId(bots), botId)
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

/** Files every bot whose saved line passes through `botId` directly under `under`. A bot that reports
 *  there already has no change, so it is never saved again. */
function filedUnder(
  bots: readonly ReportingBot[],
  botId: string,
  under: string
): BotReportsToChange[] {
  const known = byId(bots)
  return bots
    .filter(
      (bot) =>
        bot.id !== botId && bot.reportsTo !== under && chainFrom(known, bot.id).includes(botId)
    )
    .map((bot) => ({ id: bot.id, reportsTo: under }))
}

/** What saving `managerId` (null: the owner) as `botId`'s manager changes. A manager that reports to
 *  another bot stands for the top of its line, and the bot's own reports follow it there. */
export function planBotReportsTo(
  bots: readonly ReportingBot[],
  botId: string,
  managerId: string | null
): BotReportsToPlan {
  if (managerId === null) {
    // A top-level bot keeps its reports. A bot further down, which only a damaged or older line
    // holds, is filed directly under it, or clearing a loop would leave that bot two levels deep.
    return { ok: true, reportsTo: undefined, moved: filedUnder(bots, botId, botId) }
  }
  const known = byId(bots)
  if (managerId === botId) {
    return { ok: false, code: BOT_REPORTS_TO_CYCLE }
  }
  if (!known.has(managerId)) {
    return { ok: false, code: BOT_REPORTS_TO_UNKNOWN }
  }
  const line = lineFrom(known, managerId)
  if (line.above.includes(botId)) {
    return { ok: false, code: BOT_REPORTS_TO_CYCLE }
  }
  // A read shows a line that loops or names a missing bot as top-level, but a bot saved under it would
  // never reach the owner: refused. Saving the damaged bot's own line is what repairs it.
  if (line.damage) {
    return { ok: false, code: line.damage }
  }
  const top = line.above.at(-1) ?? managerId
  return { ok: true, reportsTo: top, moved: filedUnder(bots, botId, top) }
}

/** A deleted bot's reports move up to the top of its line, or to the owner when that line is damaged. */
export function planBotReportsAfterDelete(
  bots: readonly ReportingBot[],
  deletedId: string
): BotReportsToChange[] {
  const line = lineFrom(byId(bots), deletedId)
  const top = line.damage ? undefined : line.above.at(-1)
  const reports = bots.filter((bot) => bot.id !== deletedId && bot.reportsTo === deletedId)
  const moved = reports.map((bot) => ({ id: bot.id, reportsTo: top }))
  if (top !== undefined) {
    return moved
  }
  // Each report is top-level now, and a loop the deleted bot was on is open: a bot further down it is
  // filed directly under that report, as when a line is cleared.
  const left = bots
    .filter((bot) => bot.id !== deletedId)
    .map((bot) => (bot.reportsTo === deletedId ? { id: bot.id } : bot))
  return [...moved, ...reports.flatMap((report) => filedUnder(left, report.id, report.id))]
}
