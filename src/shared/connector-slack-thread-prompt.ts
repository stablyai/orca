import type { ConnectorAsker } from './connectors/connector-cloud-contract'
import type { ConnectorSource } from './connectors/external-conversation-link'

// A Slack message's ref as its thread's ref and the message's own ts; only source ids pass.
export function slackThreadOf(asker: ConnectorAsker): { thread: string; reply: boolean } | null {
  const ref = /^(slack:[A-Z0-9]+:[A-Z0-9]+:(\d+\.\d+))(?::(\d+\.\d+))?$/.exec(
    asker.messageRef ?? ''
  )
  return ref ? { thread: ref[1], reply: ref[3] !== undefined && ref[3] !== ref[2] } : null
}

// A thread read costs the cloud a pass over the whole thread, so a started bot reads a few big
// pages at most rather than paging back to the first post.
const THREAD_READ_LIMIT = 100
const THREAD_READS = 3

/** Orca's note on a chat's first message when it was a reply partway through a Slack thread: where
 *  the thread is, and a bounded way to read it. What the cloud read of the thread can be partial or
 *  empty, and without this the bot can't tell it is in one. Where the `more` line already names the
 *  read, the note only bounds it. Null for a top-level post, a DM, or any other source. */
export function connectorThreadNote(source: ConnectorSource, asker: ConnectorAsker): string | null {
  const thread = source === 'slack' ? slackThreadOf(asker) : null
  if (!thread?.reply) {
    return null
  }
  const read = `\`orca slack read ${thread.thread} --limit ${THREAD_READ_LIMIT}\``
  const bound = `It shows the newest ${THREAD_READ_LIMIT} messages, oldest first. Go further back, with the --before ref it ends with, only if the request needs older posts, and stop at ${THREAD_READS} reads in all; then say which part of the thread you didn't read.`
  if (asker.context.some((item) => item.kind === 'more')) {
    return `For the rest of the thread, add --limit ${THREAD_READ_LIMIT} to the read named above. ${bound}`
  }
  const given = asker.context.some(
    (item) => item.kind === 'earlier' || item.kind === 'no_access' || item.kind === 'bot'
  )
  return given
    ? `They wrote this in a thread. What's above is what Orca read of it, and it can leave posts out. If you need more of it, use ${read}. ${bound}`
    : `They wrote this in a thread, and nothing of the thread before it reached you. Read it before you act, with ${read}. ${bound}`
}

export function slackAddressLine(asker: ConnectorAsker, mentioned: true | undefined): string {
  if (asker.place.kind === 'direct_message') {
    return '[Orca: they sent this directly to you in Slack; answer this message unless you already answered it]'
  }
  return mentioned
    ? '[Orca: they explicitly @mentioned you in this Slack message; answer this message unless you already answered it]'
    : '[Orca: if this Slack message is addressed only to another bot, ignore it]'
}
