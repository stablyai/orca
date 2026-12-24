import { parseAgentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'

type BotPostKind = 'comment' | 'review' | 'inline comment'

export type PullRequestBotPost = { kind: BotPostKind; author: string; pr: string; href: string }

const POST_FRAGMENT: Record<BotPostKind, RegExp> = {
  comment: /^#issuecomment-\d+$/u,
  review: /^#pullrequestreview-\d+$/u,
  'inline comment': /^#discussion_r\d+$/u
}

const BOT_POST_ID = /^pr-review:([^/]+)\/([^/]+)\/([^/#]+)#(\d+):.+$/u
const BOT_POST_TEXT =
  /^New (comment|review|inline comment) by ([\w[\]-]+) on ([\w.-]+#\d+)\.\n(https:\/\/[^\s]+)$/u

export function parsePullRequestBotPost(
  text: string,
  itemId: string | undefined
): PullRequestBotPost | null {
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
      POST_FRAGMENT[kind].test(url.hash) &&
      pr.toLowerCase() === `${repo}#${number}`
      ? { kind, author, pr, href }
      : null
  } catch {
    return null
  }
}
