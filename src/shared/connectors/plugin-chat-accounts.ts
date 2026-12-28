// Orca never reads inside an id. It only writes the separators differently, and `:`, which ends the
// account in the id of a conversation.
export const pluginIdPart = (id: string): string => id.replace(/[%/:]/g, encodeURIComponent)

/** A person in a tag, as in a web address and with nothing that Markdown could read. */
export const pluginTagId = (id: string): string =>
  encodeURIComponent(id).replace(
    /[!'()*_~]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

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

export const pluginAccountOfConversation = (externalId: string): string => externalId.split(':')[0]!

export const isPluginGroupConversation = (externalId: string): boolean =>
  /^(thread|reply)\//.test(externalId.split(':')[2] ?? '')
