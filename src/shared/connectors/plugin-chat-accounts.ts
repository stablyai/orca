import { PLUGIN_CHAT_APPS_ENABLED } from '../plugins/contributions/plugin-chat-app-contribution'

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

/** What the ids of all accounts of a chat app begin with. */
export const pluginAccountsOf = ({ pluginKey, app }: { pluginKey: string; app: string }): string =>
  [pluginKey, app, ''].map(pluginIdPart).join('/')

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
  /^plugin:[^:/\s]+\/[^:/\s]+\/[^:/\s]*\/[^:/\s]+:/.test(text) ||
  // An id with spaces needs the rest as well.
  (PLUGIN_CHAT_APPS_ENABLED &&
    /^plugin:[^:/\s]+\/[^:/\s]+\/[^:/]*\/[^:/]+:/.test(text) &&
    (/^[^:]*:[^:]*:workspace$/.test(text) || parsePluginRef(text) !== null))

export type PluginRef = {
  account: string
  chat: string
  kind: 'person' | 'group' | PluginConversationKind
  id?: string
}

/** Null for anything but one of the refs above, read with each part as it is always written. */
export function parsePluginRef(ref: string): PluginRef | null {
  const [, account, place, rest] = ref.split(':')
  const [, kind, id] = /^(person|direct|group|thread|reply)(?:\/([^/]+))?$/.exec(rest ?? '') ?? []
  const needsId = kind === 'thread' || kind === 'reply'
  if (ref.split(':').length !== 4 || !account || !place || !isRefKind(kind)) {
    return null
  }
  try {
    return needsId === (id !== undefined)
      ? {
          account,
          chat: decodeURIComponent(place),
          kind,
          ...(id ? { id: decodeURIComponent(id) } : {})
        }
      : null
  } catch {
    return null
  }
}

const isRefKind = (kind: string | undefined): kind is PluginRef['kind'] => kind !== undefined

export const pluginAccountOfConversation = (externalId: string): string => externalId.split(':')[0]!

export const isPluginGroupConversation = (externalId: string): boolean =>
  /^(thread|reply)\//.test(externalId.split(':')[2] ?? '')
