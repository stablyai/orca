import type { BotSlackResult } from '../connector-bot-slack-contract'
import type { ConnectorBotTeamsCompany } from '../connector-bot-teams-contract'

/** Whom a browser trip linked, as the host answers its clients. */
export type ConnectorLinkedAccount = {
  identity: { userId: string; name: string; handle: string; email?: string }
  workspace?: { id: string; name: string; urlKey: string; domain?: string }
  install: 'installed' | 'needs_admin' | 'requested' | 'none'
  /** The person's own login stays on the host. */
  sealedLogin?: undefined
  teamsSetup?: { botId: string; company: ConnectorBotTeamsCompany }
}

/** A trip's page; `addAccess` and `clientLoopback` come back from a host that has them. */
export type ConnectorTripStart = {
  tripId: string
  authorizeUrl: string
  addAccess?: true
  clientLoopback?: true
  /** Teams: the page where a company's admin allows Orca. */
  allowUrl?: string
}

/** A trip's end: the linked account, or null when it ends at "Open Orca" and its deep link redeems. */
export type ConnectorTripResult = BotSlackResult<ConnectorLinkedAccount | null>

export type ConnectorTripWait =
  | { state: 'waiting' }
  | { state: 'done'; result: ConnectorTripResult }
