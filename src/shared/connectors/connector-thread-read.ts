// How a bot reads the thread its message came from, named from the message's ref.
import type { ConnectorAsker } from './connector-cloud-contract'
import type { ConnectorSource } from './external-conversation-link'

// A Slack message's ref as its thread's ref and the message's own ts; only source ids pass.
export function slackThreadOf(asker: ConnectorAsker): { thread: string; reply: boolean } | null {
  const ref = /^(slack:[A-Z0-9]+:[A-Z0-9]+:(\d+\.\d+))(?::(\d+\.\d+))?$/.exec(
    asker.messageRef ?? ''
  )
  return ref ? { thread: ref[1], reply: ref[3] !== undefined && ref[3] !== ref[2] } : null
}

const DISCORD_MESSAGE_REF =
  /^(discord:(?:\d{17,20}|discord\.com):\d{17,20})(?::(\d{17,20})(?::\d{17,20})?|::\d{17,20})?$/

// How the bot reads the whole thread where more was posted than its context carries.
export function threadReadCommand(source: ConnectorSource, asker: ConnectorAsker): string | null {
  if (source === 'slack') {
    const thread = slackThreadOf(asker)
    return thread ? `orca slack read ${thread.thread}` : null
  }
  if (source === 'discord') {
    const ref = DISCORD_MESSAGE_REF.exec(asker.messageRef ?? '')
    return ref ? `orca discord read ${ref[2] ? `${ref[1]}:${ref[2]}` : ref[1]}` : null
  }
  const issue = source === 'github' ? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(asker.place.id) : null
  return issue
    ? `gh ${asker.place.kind === 'pull_request' ? 'pr' : 'issue'} view ${issue[2]} --repo ${issue[1]} --comments`
    : null
}
