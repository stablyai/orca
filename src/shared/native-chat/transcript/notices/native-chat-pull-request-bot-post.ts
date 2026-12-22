import { parseAgentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'

type BotPostKind = 'comment' | 'review' | 'inline comment'

const BOT_POST_ID = /^pr-review:([^/]+)\/([^/]+)\/([^/#]+)#(\d+):.+$/u
const BOT_POST_TEXT =
  /^New (comment|review|inline comment) by ([\w[\]-]+) on ([\w.-]+#\d+)\.\n(https:\/\/[^\s]+)$/u

export function parsePullRequestBotPost(
  text: string,
  itemId: string | undefined
): { kind: BotPostKind; author: string; pr: string; href: string } | null {
  const identity = itemId ? parseAgentJournalItemKey(itemId) : null
  const key = identity?.provider === 'orca' ? BOT_POST_ID.exec(identity.clientMessageId) : null
  const match = BOT_POST_TEXT.exec(text)
  if (!key || !match) {
    return null
  }
  const [, host, owner, repo, number] = key
  const [, kind, author, pr, href] = match
  if (
    !author ||
    !pr ||
    !href ||
    (kind !== 'comment' && kind !== 'review' && kind !== 'inline comment')
  ) {
    return null
  }
  try {
    const url = new URL(href)
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.host.toLowerCase() === host &&
      url.pathname.toLowerCase() === `/${owner}/${repo}/pull/${number}` &&
      pr.toLowerCase() === `${repo}#${number}`
      ? { kind, author, pr, href }
      : null
  } catch {
    return null
  }
}
