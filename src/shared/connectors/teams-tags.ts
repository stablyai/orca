import type { ConnectorMessageAsker } from '../connector-message-asker'
import { TEAMS_ID } from '../connector-bot-teams-contract'
import { shownConnectorName } from './connector-file-line'

/** How somebody is tagged in Teams, without its `<` and `>`. */
export const TEAMS_TAG = `@${TEAMS_ID}`
const TAG = new RegExp(`<${TEAMS_TAG}>`, 'g')
// A preview is made anew while an answer is written, so a long chat isn't read through for it.
export const MOST_ASKERS = 50

/** An answer's Teams tags as names, for a preview or a notification: who asked, else `@user`. Only
 *  for a chat Teams asked in: anywhere else such a tag is ordinary text. `askers`: the chat's,
 *  newest first, read only when there is a tag. */
export function withTeamsNames(
  text: string,
  askers: () => Iterable<Pick<ConnectorMessageAsker, 'source' | 'userId' | 'name'> | undefined>
): string {
  const unnamed = new Set(text.match(TAG))
  if (unnamed.size === 0) {
    return text
  }
  const names = new Map<string, string | null>()
  let looked = 0
  for (const asker of askers()) {
    if (asker?.source === 'teams' && !names.get(asker.userId)) {
      const name = shownConnectorName(asker.name)
      names.set(asker.userId, name)
      if (name) {
        unnamed.delete(`<@${asker.userId}>`)
      }
    }
    looked += 1
    if (unnamed.size === 0 || looked === MOST_ASKERS) {
      break
    }
  }
  return names.size > 0
    ? text.replace(TAG, (tag) => `@${names.get(tag.slice(2, -1)) ?? 'user'}`)
    : text
}
