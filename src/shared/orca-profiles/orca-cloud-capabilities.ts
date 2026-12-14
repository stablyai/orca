import type { OrcaCloudTeamPolicy } from './orca-cloud-team-policy'

export type OrcaCloudCapabilityFlags = Record<string, boolean>

export type OrcaCloudCapabilities = {
  flags: OrcaCloudCapabilityFlags
  refreshedAt: number
  refreshedAtSource?: 'server' | 'fallback'
  receivedAt?: number
  teamPolicy?: OrcaCloudTeamPolicy
  /** The web console's https origin, as auth advertises it (its ticket URLs land there). */
  consoleOrigin?: string
}

/**
 * The Relay one-link rollout, resolved per account by Orca Cloud (permille plus an account
 * allowlist on the server); absent means off.
 */
export const ORCA_CLOUD_RELAY_ONE_LINK_FLAG = 'relay.oneLink'

/** Sharing agents with teammates, resolved per account by Orca Cloud; absent means off. */
export const ORCA_CLOUD_TEAM_SHARING_FLAG = 'bots.teamSharing'

/** Feishu/Lark connector off switch: on when absent, off for an account Orca Cloud sends false to. */
export const ORCA_CLOUD_LARK_CONNECTOR_FLAG = 'bots.larkConnector'

/** Telegram connector off switch: on when absent, off for an account Orca Cloud sends false to. */
export const ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG = 'bots.telegramConnector'

/** DingTalk connector off switch: on when absent, off for an account Orca Cloud sends false to. */
export const ORCA_CLOUD_DINGTALK_CONNECTOR_FLAG = 'bots.dingtalkConnector'
