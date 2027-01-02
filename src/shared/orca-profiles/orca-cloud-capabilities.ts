import type { OrcaCloudTeamPolicy } from './orca-cloud-team-policy'

type OrcaCloudCapabilityFlags = Record<string, boolean>

export type OrcaCloudCapabilities = {
  flags: OrcaCloudCapabilityFlags
  /** Preserve an invalid SSO flag without invalidating unrelated team policy. */
  invalidEnterpriseSso?: boolean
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

/** Moving bots between the account's computers, resolved per account by Orca Cloud; absent means off. */
export const ORCA_CLOUD_BOT_MOVES_FLAG = 'bots.moves'

/** Phones signed in to the account opening its computers, resolved per account; absent means off. */
export const ORCA_CLOUD_PHONE_SIGN_IN_FLAG = 'mobile.signInWithPass'

/** Feishu/Lark connector off switch: on when absent, off for an account Orca Cloud sends false to. */
export const ORCA_CLOUD_LARK_CONNECTOR_FLAG = 'bots.larkConnector'

/** Telegram connector off switch: on when absent, off for an account Orca Cloud sends false to. */
export const ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG = 'bots.telegramConnector'

/**
 * One Relay link per computer for the agents it shares, resolved per account; absent means off. The
 * owner's account and the teammate's must both have it, else each shared agent keeps its own link.
 */
export const ORCA_CLOUD_SHARED_HOST_ONE_LINK_FLAG = 'bots.sharedHostOneLink'
