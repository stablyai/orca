// Orca never reads inside an id. It only writes the separators differently, and `:`, which ends the
// account in the id of a conversation.
export const pluginIdPart = (id: string): string => id.replace(/[%/:]/g, encodeURIComponent)

/** The same for the same account each time it is connected: its people and chats are kept under it. */
export function pluginAccountId(account: {
  pluginKey: string
  app: string
  server?: string
  me: { id: string }
}): string {
  const { pluginKey, app, server = '', me } = account
  return [pluginKey, app, server, me.id].map(pluginIdPart).join('/')
}

/** `direct`: a chat of two, and its threads. In a group a `thread` of the app, or a chain of
 *  `reply`, named by the message that began it. */
export type PluginConversationKind = 'direct' | 'thread' | 'reply'

export function pluginConversationId(conversation: {
  account: string
  chat: string
  kind: PluginConversationKind
  id?: string
}): string {
  const { account, chat, kind, id } = conversation
  const place = id === undefined ? kind : `${kind}/${pluginIdPart(id)}`
  return `${account}:${pluginIdPart(chat)}:${place}`
}

export function parsePluginConversation(externalId: string): {
  account: string
  chat: string
  kind: string
  id?: string
} {
  const [account = '', chat = '', place = ''] = externalId.split(':')
  const [kind = '', id] = place.split('/')
  return {
    account,
    chat: decodeURIComponent(chat),
    kind,
    ...(id === undefined ? {} : { id: decodeURIComponent(id) })
  }
}

/** How an assistant names a place: the id of a conversation there, and of a group itself. */
export const pluginPlaceRef = (externalId: string): string => `plugin:${externalId}`
export const pluginGroupRef = (account: string, chat: string): string =>
  pluginPlaceRef(`${account}:${pluginIdPart(chat)}:group`)
export const pluginWorkspaceRef = (account: string): string => `plugin:${account}:workspace`

// "plugin:" also starts ordinary titles, so only what names an account counts.
export const isPluginRef = (text: string): boolean =>
  /^plugin:[^:/\s]+\/[^:/\s]+\/[^:/\s]*\/[^:/\s]+:/.test(text)

export const pluginAccountOfConversation = (externalId: string): string => externalId.split(':')[0]!

export const isPluginGroupConversation = (externalId: string): boolean =>
  /^(thread|reply)\//.test(externalId.split(':')[2] ?? '')
