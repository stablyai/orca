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

/** An agent_error's line by its cause. A machine that names no cause keeps the plain line. */
function agentErrorSentence(
  { cause, httpStatus }: ConnectorFailure,
  agent: string,
  bot: string | undefined
): string {
  const stopped = `so ${bot ?? 'Orca'} stopped.`
  const code = httpStatus === undefined ? '' : ` (error ${httpStatus})`
  const plain = `${agent} ran into an error, ${stopped} Send again to retry.`
  switch (cause) {
    case 'unavailable':
      return `${agent} is unavailable right now${code}, ${stopped} Send again in a moment.`
    case 'overloaded':
      return `${agent} is busy right now${code}, ${stopped} Send again in a moment.`
    case 'connection_lost':
      return `${agent} lost its connection, ${stopped} Send again to retry.`
    case 'model_unavailable':
      return `${agent} can’t use the model ${bot ?? 'it'} is set to, ${stopped} Ask ${OWNER} to pick another in Orca.`
    case 'other':
      return `${plain} Details are in ${bot ? `${bot}’s` : 'the'} chat in Orca.`
    case undefined:
      return plain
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
    case 'unconfirmed':
      return `Lost track of this on ${ownersMachine}. It may still finish. Check Orca.`
    case 'agent_error':
      return agentErrorSentence(failure, agent, bot)
  }
}

/** A paused bot's notice: its owner is told to turn it back on, anyone else whom to ask. */
export function botPausedSentence(botName: string, toOwner: boolean): string {
  return toOwner
    ? `${botName} is paused. Turn it back on in Orca.`
    : `${botName} is paused. Ask ${OWNER} to turn it back on.`
}
