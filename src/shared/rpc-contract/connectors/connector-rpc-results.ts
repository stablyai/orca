import type { BotResultPlaces } from '../../bots/connectors/bot-result-places'
import type {
  ConnectorPluginClaim,
  ConnectorPluginRefusal,
  ConnectorPluginSignIn,
  ConnectorPluginState
} from '../../connector-bot-plugin-contract'
import type {
  ConnectorDiscordDisconnectResponse,
  ConnectorDiscordGuildsResponse,
  ConnectorDiscordInstallResponse,
  ConnectorDiscordJoinGuildResponse,
  ConnectorDiscordPeopleResponse
} from '#shared/connector-bot-discord-contract'
import type {
  ConnectorGitHubState,
  ConnectorGitHubUsersResponse
} from '#shared/connector-bot-github-contract'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkCheckApprovalResult,
  ConnectorLarkDiagnosticsResult,
  ConnectorLarkHearsAppsResult,
  ConnectorLarkManualConnectResult,
  ConnectorLarkPeopleResult,
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkState
} from '#shared/connector-bot-lark-contract'
import type {
  ConnectorLinearMembersResponse,
  ConnectorLinearState
} from '#shared/connector-bot-linear-contract'
import type {
  BotSlackResult,
  ConnectorBotSlackHandOffResponse,
  ConnectorBotSlackMembersResponse,
  ConnectorBotSlackPostAsResponse,
  ConnectorBotSlackStateResponse,
  ConnectorBotSlackViaOrcaResponse
} from '#shared/connector-bot-slack-contract'
import type {
  ConnectorBotTeamsCompany,
  ConnectorBotTeamsFileResponse,
  ConnectorBotTeamsNameResponse,
  ConnectorBotTeamsPeopleResponse,
  ConnectorBotTeamsRemoveResponse,
  ConnectorBotTeamsSetupResponse,
  TeamsOffered
} from '#shared/connector-bot-teams-contract'
import type {
  ConnectorWeComClaimResult,
  ConnectorWeComConnectResult,
  ConnectorWeComDiagnosticsResult,
  ConnectorWeComPeopleResult,
  ConnectorWeComState
} from '#shared/connector-bot-wecom-contract'
import type {
  ConnectorTelegramCheckPrivacyResult,
  ConnectorTelegramClaimResult,
  ConnectorTelegramDiagnosticsResult,
  ConnectorTelegramFinishConnectResult,
  ConnectorTelegramPairingPollResult,
  ConnectorTelegramPairingStartResult,
  ConnectorTelegramPeopleResult,
  ConnectorTelegramState
} from '#shared/connector-bot-telegram-contract'
import type {
  IMessageAccess,
  IMessageCard,
  IMessageProblem,
  IMessageSetupView
} from '#shared/connector-imessage-contract'
import type {
  ConnectorLinkedAccount,
  ConnectorTripStart,
  ConnectorTripWait
} from '#shared/connectors/connector-connect-result'
import type { ConnectorLinksResponse } from '#shared/connectors/connector-links-contract'
import type { SlackMirrorStatus } from '#shared/connectors/connector-slack-mirror-contract'

/** `place` comes from hosts since v1.4.265; `local` and `posts` from a chat on the host's own connectors. */
export type ConnectorReplyAnswer = {
  status: 'posted' | 'queued'
  messageId?: string
  /** Why the reply can't wake an Orca bot it mentions. */
  notices?: string[]
  place?: string
  /** Queued on this host for a Telegram, Feishu / Lark or iMessage chat. */
  local?: true
  files?: number
  posts?: number
}

/** A `manage` step's own answer; `diagnostics` answers `{ json }`. */
export type IMessageManageAnswer = Omit<IMessageAccess, 'addresses'> & {
  reason: 'connected' | 'permission' | 'signed-out' | IMessageProblem
}

/** What `bots.imessage.setup` answers, by its `action`: `state`, then `manage`, then the setup's own steps. */
type IMessageSetupAnswer =
  | IMessageCard
  // A phone's `state`.
  | Pick<IMessageCard, 'botId' | 'status'>
  | null
  | IMessageManageAnswer
  | { json: string }
  | IMessageSetupView

export type ConnectorRpcResults = {
  'bots.connect.cancel': { cancelled: boolean }
  'bots.connect.redeem': BotSlackResult<ConnectorLinkedAccount>
  'bots.connect.start': BotSlackResult<ConnectorTripStart>
  'bots.connect.wait': ConnectorTripWait
  'bots.discord.disconnect': BotSlackResult<ConnectorDiscordDisconnectResponse>
  'bots.discord.guilds': BotSlackResult<ConnectorDiscordGuildsResponse>
  'bots.discord.install': BotSlackResult<ConnectorDiscordInstallResponse>
  'bots.discord.join': BotSlackResult<ConnectorDiscordJoinGuildResponse>
  'bots.discord.people': BotSlackResult<ConnectorDiscordPeopleResponse>
  'bots.discord.setDefaultBot': BotSlackResult<undefined>
  'bots.discord.unlink': BotSlackResult<undefined>
  'bots.github.setDefaultBot': BotSlackResult<undefined>
  'bots.github.state': BotSlackResult<ConnectorGitHubState>
  'bots.github.unlink': BotSlackResult<undefined>
  'bots.github.users': BotSlackResult<ConnectorGitHubUsersResponse>
  'bots.imessage.setup': BotSlackResult<IMessageSetupAnswer>
  'bots.lark.cancelQr': BotSlackResult<undefined>
  'bots.lark.checkApproval': BotSlackResult<ConnectorLarkCheckApprovalResult>
  'bots.lark.completePairing': BotSlackResult<{
    paired: boolean
    ownerOpenId?: string
    app?: ConnectorLarkAppStatus
  }>
  'bots.lark.connectManual': BotSlackResult<ConnectorLarkManualConnectResult>
  'bots.lark.disconnect': BotSlackResult<undefined>
  'bots.lark.exportDiagnostics': BotSlackResult<ConnectorLarkDiagnosticsResult>
  'bots.lark.hearsApps': BotSlackResult<ConnectorLarkHearsAppsResult>
  'bots.lark.people': BotSlackResult<ConnectorLarkPeopleResult>
  'bots.lark.pollQr': BotSlackResult<ConnectorLarkQrPollResult>
  'bots.lark.startQr': BotSlackResult<ConnectorLarkQrStartResult>
  'bots.lark.state': BotSlackResult<ConnectorLarkState>
  'bots.linear.members': BotSlackResult<ConnectorLinearMembersResponse>
  'bots.linear.setDefaultBot': BotSlackResult<undefined>
  'bots.linear.state': BotSlackResult<ConnectorLinearState>
  'bots.linear.unlink': BotSlackResult<undefined>
  'bots.links.list': BotSlackResult<ConnectorLinksResponse>
  'bots.links.unlink': BotSlackResult<undefined>
  'bots.resultPlaces': BotResultPlaces
  'bots.slack.adoptApp': BotSlackResult<undefined>
  'bots.slack.forgetGrant': BotSlackResult<undefined>
  'bots.slack.handOff': BotSlackResult<ConnectorBotSlackHandOffResponse>
  'bots.slack.members': BotSlackResult<ConnectorBotSlackMembersResponse>
  'bots.slack.remove': BotSlackResult<undefined>
  'bots.slack.saveGrant': BotSlackResult<{ teamId: string }>
  'bots.slack.setPostAs': BotSlackResult<ConnectorBotSlackPostAsResponse | undefined>
  'bots.slack.setUpApp': BotSlackResult<ConnectorBotSlackViaOrcaResponse>
  'bots.slack.state': BotSlackResult<ConnectorBotSlackStateResponse>
  'bots.plugin.claimState': BotSlackResult<ConnectorPluginClaim | null>
  'bots.plugin.connect': BotSlackResult<
    ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn
  >
  'bots.plugin.signIn': BotSlackResult<
    ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn
  >
  'bots.plugin.stopSignIn': BotSlackResult<undefined>
  'bots.plugin.disconnect': BotSlackResult<undefined>
  'bots.plugin.people': BotSlackResult<ConnectorTelegramPeopleResult>
  'bots.plugin.retry': BotSlackResult<undefined>
  'bots.plugin.state': BotSlackResult<ConnectorPluginState>
  'bots.telegram.cancelPairing': BotSlackResult<undefined>
  'bots.telegram.checkPrivacy': BotSlackResult<ConnectorTelegramCheckPrivacyResult>
  'bots.telegram.claimState': BotSlackResult<ConnectorTelegramClaimResult>
  'bots.telegram.clearWebhookAndConnect': BotSlackResult<ConnectorTelegramFinishConnectResult>
  'bots.telegram.connectToken': BotSlackResult<ConnectorTelegramClaimResult>
  'bots.telegram.disconnect': BotSlackResult<undefined>
  'bots.telegram.exportDiagnostics': BotSlackResult<ConnectorTelegramDiagnosticsResult>
  'bots.teams.offered': BotSlackResult<TeamsOffered | undefined>
  'bots.teams.redeem': BotSlackResult<ConnectorLinkedAccount>
  'bots.teams.cancel': BotSlackResult<undefined>
  'bots.teams.wait': ConnectorTripWait
  'bots.teams.state': BotSlackResult<{ companies: ConnectorBotTeamsCompany[] }>
  'bots.teams.setUp': BotSlackResult<Partial<ConnectorBotTeamsSetupResponse> & ConnectorTripStart>
  'bots.teams.disconnect': BotSlackResult<ConnectorBotTeamsRemoveResponse | undefined>
  'bots.teams.name': BotSlackResult<ConnectorBotTeamsNameResponse>
  'bots.teams.linkMe': BotSlackResult<ConnectorTripStart>
  'bots.teams.people': BotSlackResult<ConnectorBotTeamsPeopleResponse>
  'bots.teams.file': BotSlackResult<ConnectorBotTeamsFileResponse>
  'bots.telegram.people': BotSlackResult<ConnectorTelegramPeopleResult>
  'bots.telegram.pollPairing': BotSlackResult<ConnectorTelegramPairingPollResult>
  'bots.telegram.retry': BotSlackResult<undefined>
  'bots.telegram.startPairing': BotSlackResult<ConnectorTelegramPairingStartResult>
  'bots.telegram.state': BotSlackResult<ConnectorTelegramState>
  'bots.wecom.state': BotSlackResult<ConnectorWeComState>
  'bots.wecom.connect': BotSlackResult<ConnectorWeComConnectResult>
  'bots.wecom.claimState': BotSlackResult<ConnectorWeComClaimResult>
  'bots.wecom.retry': BotSlackResult<undefined>
  'bots.wecom.people': BotSlackResult<ConnectorWeComPeopleResult>
  'bots.wecom.disconnect': BotSlackResult<undefined>
  'bots.wecom.exportDiagnostics': BotSlackResult<ConnectorWeComDiagnosticsResult>
  'connector.leaveThread': { ok: true; already?: true }
  'connector.postOwner': {
    status: 'queued'
    source: 'lark' | 'telegram' | 'imessage' | 'wecom' | 'plugin'
    place: string
  }
  'connector.react': { ok: true }
  'connector.reply': ConnectorReplyAnswer
  'connector.slackMirror.post': { ok: boolean }
  'connector.slackMirror.set': { ok: boolean }
  'connector.slackMirror.status': { status: SlackMirrorStatus | null }
  /** Hosts before v1.4.285 leave out `laterTurn`. */
  'connector.wakeReplyPlace': { place: string | null; laterTurn?: true }
}
