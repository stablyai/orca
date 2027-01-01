import type { LocalConnectorHostFailureReason } from './connectors/local-connector-host-contract'
import type { PluginChatAppField } from './plugins/contributions/plugin-chat-app-contribution'

/** Off, or a host without chat app plugins. */
export const BOT_PLUGIN_OFF = 'plugin_chat_off'

/** A chat app of an installed plugin that is turned on. */
export type ConnectorPluginApp = {
  pluginKey: string
  app: string
  name: string
  fields: PluginChatAppField[]
  connectorPanelId?: string
}

export type ConnectorPluginAccountState =
  | 'plugin-stopped'
  | 'connecting'
  | 'connected'
  | 'waiting'
  | 'removing'
  | 'signed-out'
  | 'blocked'
  | 'other-bot'

export type ConnectorPluginAccount = {
  /** `pluginAccountId`. */
  id: string
  botId: string
  state: ConnectorPluginAccountState
  /** What the plugin said, for the owner only. */
  text?: string
  /** Who proved to be the owner with the pair code. */
  owner?: { id: string; name?: string }
  /** Of the login, what is no secret. */
  typed?: Record<string, string>
}

export type ConnectorPluginState = {
  /** The saved logins cannot be used now, so `accounts` is empty. */
  failure?: LocalConnectorHostFailureReason
  apps: ConnectorPluginApp[]
  accounts: ConnectorPluginAccount[]
}

export type ConnectorPluginRefusal = {
  status: 'refused'
  reason:
    | 'signed-out'
    | 'blocked'
    | 'other-bot'
    | 'failed'
    | 'plugin-stopped'
    | 'in-use'
    | 'busy'
    | 'not-saved'
    | 'gone'
  /** What the plugin said, for the owner only. */
  message?: string
}

/** The plugin signs somebody in with more than the fields of its entry. */
export type ConnectorPluginSignIn = {
  status: 'signing-in'
  signIn: string
  /** What the person has to do now. */
  step?: {
    qr?: string
    link?: string
    code?: string
    text?: string
    /** Not a time, as the clock of another computer may be wrong. */
    leftMs?: number
  }
  /** Boxes to fill in; without any the person only goes on. */
  ask?: { id: string; fields: PluginChatAppField[] }
}

/** An account without an owner waits for `code` in a direct message to `name`, as it is called there. */
export type ConnectorPluginClaim =
  | { status: 'pending'; accountId: string; code: string; name?: string }
  | { status: 'claimed'; accountId: string; owner: { id: string; name?: string } }
