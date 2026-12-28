// Orca never reads inside an id. It only writes the separators differently, and `:`, which ends the
// account in the id of a conversation.
const part = (id: string): string => id.replace(/[%/:]/g, encodeURIComponent)

/** The same for the same account each time it is connected: its people and chats are kept under it. */
export function pluginAccountId(account: {
  pluginKey: string
  app: string
  server?: string
  me: { id: string }
}): string {
  const { pluginKey, app, server = '', me } = account
  return [pluginKey, app, server, me.id].map(part).join('/')
}
