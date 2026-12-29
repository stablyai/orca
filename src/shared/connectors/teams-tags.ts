import type { ConnectorAsker } from '../connector-asker-contract'
import type { ConnectorMessageAsker } from '../connector-message-asker'
import { TEAMS_ID } from '../connector-bot-teams-contract'
import { shownConnectorName } from './connector-file-line'

/** How somebody is tagged in Teams, without its `<` and `>`. */
export const TEAMS_TAG = `@${TEAMS_ID}`
const TAG = new RegExp(`<${TEAMS_TAG}>`, 'g')
const MOST_PEOPLE = 100

/** The people of a delivered request, as the agent is told their ids: who asked and whoever wrote
 *  before them in the thread. */
export function teamsPeopleIn(askers: readonly (ConnectorAsker | undefined)[]): [string, string][] {
  const names = new Map<string, string>()
  for (const asker of askers) {
    const earlier = (asker?.context ?? []).flatMap((item) => ('userId' in item ? [item] : []))
    for (const person of [...earlier, asker?.via, asker]) {
      const name = shownConnectorName(person?.name)
      if (person && name) {
        names.set(person.userId, name)
      }
    }
  }
  return [...names].slice(-MOST_PEOPLE)
}

type TeamsAsker = Pick<ConnectorMessageAsker, 'source' | 'userId' | 'name' | 'people'>

/** Whom one of a chat's messages names in Teams, by id; null for a message from anywhere else. */
export function teamsNamesOf(asker: TeamsAsker | undefined): readonly [string, string][] | null {
  if (asker?.source !== 'teams') {
    return null
  }
  const name = shownConnectorName(asker.name)
  const people = new Map(asker.people)
  if (name && !people.has(asker.userId)) {
    people.set(asker.userId, name)
  }
  return [...people]
}

/** An answer's Teams tags as names, for a preview or a notification. Only for a chat Teams asked in:
 *  anywhere else such a tag is ordinary text. `askers`: the chat's, newest first, read as needed. */
export function withTeamsNames(
  text: string,
  askers: () => Iterable<TeamsAsker | undefined>
): string {
  const tagged = new Set(text.match(TAG))
  if (tagged.size === 0) {
    return text
  }
  const names = new Map<string, string>()
  let fromTeams = false
  for (const asker of askers()) {
    const people = teamsNamesOf(asker)
    fromTeams ||= people !== null
    for (const [id, name] of people ?? []) {
      const tag = `<@${id}>`
      if (tagged.delete(tag)) {
        names.set(tag, name)
      }
    }
    if (tagged.size === 0) {
      break
    }
  }
  return fromTeams ? text.replace(TAG, (tag) => `@${names.get(tag) ?? 'user'}`) : text
}
