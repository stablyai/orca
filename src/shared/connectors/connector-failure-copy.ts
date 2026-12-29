// Ported word for word from orca-cloud's connector-copy.ts (failed, botPaused) for the connectors
// Orca runs itself. They can't mention people, so the owner reads as the cloud's fallback.
import type { ConnectorFailure } from './connector-failure-contract'

const OWNER = 'the bot’s owner'
// Further off than this, a reset time names its day.
const SAME_DAY_MS = 20 * 60 * 60 * 1000
const WEEKLY_WINDOWS = new Set(['weekly', 'weeklyModel'])

const machineWord = (platform: string | undefined) =>
  platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'PC' : 'computer'

/** A reset time in the machine's zone ("6:39 PM EDT", with its day when far); UTC when unreadable. */
export function zonedResetTime(resetsAt: number, at: number, timeZone: string | undefined): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(resetsAt - at > SAME_DAY_MS ? { weekday: 'short' } : {})
  }
  const format = (zone: string) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })
      .format(resetsAt)
      .replace(/^(\w+), /, '$1 ')
  try {
    return format(timeZone ?? 'UTC')
  } catch {
    return format('UTC')
  }
}

/** Why the agent couldn't answer, and what to do next. */
export function connectorFailureSentence(
  failure: ConnectorFailure,
  party: { botName?: string; platform?: string },
  at: number
): string {
  const ownersMachine = `${OWNER}’s ${machineWord(party.platform)}`
  const { botName: bot } = party
  const named = failure.agentName
  const agent = named ?? 'The agent'
  const actor = bot ?? 'Orca'
  switch (failure.category) {
    case 'signed_out':
      return `${actor} can’t use ${named ?? 'its agent'} until ${OWNER} signs in again.`
    case 'usage_limit': {
      // Opens the sentence, where the cloud's reads as a mention.
      const account = `The bot’s owner’s ${named ? `${named} account` : 'agent account'}`
      const resetsAt = failure.usageLimit?.resetsAt
      if (resetsAt === undefined) {
        return `${account} is out of usage for now. Try again later.`
      }
      const until = zonedResetTime(resetsAt, at, failure.timeZone)
      const model = failure.usageLimit?.model
      const hit =
        model && failure.usageLimit?.window === 'weeklyModel'
          ? `hit its ${model} limit`
          : WEEKLY_WINDOWS.has(failure.usageLimit?.window ?? '')
            ? 'hit its weekly limit'
            : undefined
      return hit
        ? `${account} ${hit} until ${until}. Send again then.`
        : `${account} is out of usage until ${until}. Send again then.`
    }
    case 'not_set_up':
      return `${agent} isn’t set up on ${ownersMachine}, so ${actor} can’t run.`
    case 'folder_missing':
      return bot
        ? `${bot}’s folder is missing on ${ownersMachine}, so it can’t run.`
        : `The folder is missing on ${ownersMachine}.`
    case 'model_unavailable':
      return `${agent} can’t use this chat’s model, so ${actor} stopped. The bot’s owner can pick another model in Orca.`
    case 'unconfirmed':
      return `Lost track of this on ${ownersMachine}. It may still finish. Check Orca.`
    case 'agent_error':
      return `${agent} ran into an error, so ${actor} stopped. Send again to retry. If you can open the chat in Orca, it shows what happened.`
  }
}

/** Why a message never got into its chat; null when nobody is to be told (a Stop, connectors off) or
 *  a failed reply says it (`failure`: the chat did take the message). */
export function connectorRefusalSentence(
  refused: { reason: string; failure?: ConnectorFailure },
  platform: string | undefined
): string | null {
  if (refused.failure) {
    return null
  }
  switch (refused.reason) {
    case 'agent_not_reachable':
      return `Couldn’t reach the agent in Orca on ${OWNER}’s ${machineWord(platform)}.`
    case 'disk_full':
      return `The bot’s owner’s ${machineWord(platform)} is out of disk space.`
    default:
      return null
  }
}

/** A paused bot's notice: its owner is told to turn it back on, anyone else whom to ask. */
export function botPausedSentence(botName: string, toOwner: boolean): string {
  return toOwner
    ? `${botName} is paused. Turn it back on in Orca.`
    : `${botName} is paused. Ask ${OWNER} to turn it back on.`
}
