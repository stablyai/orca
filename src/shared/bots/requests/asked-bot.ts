import type { BotRequestCard } from './bot-request-card'

/** The bot a request to another computer went to, by its id. A card that holds no id has the name it was
 *  sent to in both fields; that name counts only when one bot on that computer has it. */
export function findAskedBot<B extends { id: string; name: string }>(
  { toBotId, toBotName }: Pick<BotRequestCard, 'toBotId' | 'toBotName'>,
  there: readonly B[],
  everywhere: readonly B[]
): B | undefined {
  const byId = (bot: B) => bot.id === toBotId
  const exact = there.find(byId) ?? everywhere.find(byId)
  if (exact || toBotId !== toBotName) {
    return exact
  }
  const wanted = toBotName.trim().toLowerCase()
  const named = there.filter((bot) => bot.name.trim().toLowerCase() === wanted)
  return named.length === 1 ? named[0] : undefined
}
