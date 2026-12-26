/** `orca://bot-group/<groupId>?thread=<threadId>&post=<postId>`: one post in a group room. */
export type BotGroupPostLink = { groupId: string; threadId?: string; postId?: string }

const ID = /^[A-Za-z0-9_-]{1,128}$/
// Mail posts are named `mail:<session>:<ids>`; matched against stored ids, never used as a path.
const POST_ID = /^[\x21-\x7e]{1,512}$/

export function parseBotGroupPostLink(value: string): BotGroupPostLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const groupId = url.pathname.match(/^\/([^/]+)\/?$/)?.[1]
  if (url.protocol !== 'orca:' || url.host !== 'bot-group' || !groupId || !ID.test(groupId)) {
    return null
  }
  const threadId = url.searchParams.get('thread')
  const postId = url.searchParams.get('post')
  if ((threadId !== null && !ID.test(threadId)) || (postId !== null && !POST_ID.test(postId))) {
    return null
  }
  return { groupId, ...(threadId ? { threadId } : {}), ...(postId ? { postId } : {}) }
}

export function formatBotGroupPostLink({ groupId, threadId, postId }: BotGroupPostLink): string {
  const url = new URL(`orca://bot-group/${groupId}`)
  if (threadId) {
    url.searchParams.set('thread', threadId)
  }
  if (postId) {
    url.searchParams.set('post', postId)
  }
  return url.toString()
}
