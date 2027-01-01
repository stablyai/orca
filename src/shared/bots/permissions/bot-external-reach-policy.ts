// Single authoritative policy for externally-facing bots: external-reach detection,
// auto-downgrade to Ask for approval on external attach, risky-pairing detection,
// scheduled external-input automation permissions, and explicit Full-access opt-in.
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode,
  NewChatPermissionSettings
} from '../../agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '../../agent-launch/permissions/agent-chat-permission-support'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun } from '../../automations/history/automation-run'
import {
  effectiveDeclaredModes,
  resolveEffectiveBotPermissionMode,
  resolveSafeApprovalPermissionMode
} from './bot-automation-permission-policy'
import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botPluginAccounts,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  type Bot
} from '../../bot-types'
import { botShareUsable } from '../sharing/bot-team-shares'

export type BotExternalReachContext = {
  /** True when the bot has at least one enabled automation triggered by external input. */
  hasExternalAutomations?: boolean
  /** True when the host's local iMessage bridge is connected to this bot. */
  imessageConnected?: boolean
}

type BotExternalReachSource =
  | 'slack'
  | 'linear'
  | 'github'
  | 'discord'
  | 'teams'
  | 'telegram'
  | 'lark'
  | 'plugin'
  | 'google'
  | 'imessage'
  | 'who-can-ask'
  | 'automation'

export type BotExternalReachReason = 'connector' | 'who-can-ask' | 'automation'

export type BotExternalReachDescription = {
  hasExternalReach: boolean
  hasExternalConnector: boolean
  hasWhoCanAskOthers: boolean
  hasExternalAutomations: boolean
  sources: BotExternalReachSource[]
}

type BotExternalReachSubject = Pick<
  Bot,
  | 'slack'
  | 'slackApps'
  | 'linear'
  | 'linearWorkspaces'
  | 'github'
  | 'discordServers'
  | 'teamsCompanies'
  | 'telegramBots'
  | 'larkApps'
  | 'pluginAccounts'
  | 'google'
  | 'members'
  | 'shares'
  | 'hostExternalReach'
>

const EMPTY_REACH: BotExternalReachDescription = {
  hasExternalReach: false,
  hasExternalConnector: false,
  hasWhoCanAskOthers: false,
  hasExternalAutomations: false,
  sources: []
}

/** True when an automation or run consumes external input (webhooks, mail, calendar, or app events). */
export function automationConsumesExternalInput(
  automation: Pick<Automation, 'on'>,
  run?: Pick<AutomationRun, 'event'>
): boolean {
  return (automation.on?.length ?? 0) > 0 || run?.event !== undefined
}

/** True when the bot has any enabled automation triggered by external input. */
export function botHasExternalAutomations(
  botId: string,
  automations: readonly Pick<Automation, 'enabled' | 'bot' | 'on'>[]
): boolean {
  return automations.some(
    (entry) => entry.enabled && entry.bot?.botId === botId && automationConsumesExternalInput(entry)
  )
}

/** Describes every external surface through which untrusted input or other people can reach a bot. */
export function describeBotExternalReach(
  bot: BotExternalReachSubject,
  context?: BotExternalReachContext
): BotExternalReachDescription {
  const sources: BotExternalReachSource[] = []
  if (botSlackApps(bot).length > 0) {
    sources.push('slack')
  }
  if (botLinearWorkspaces(bot).length > 0) {
    sources.push('linear')
  }
  if (bot.github !== null) {
    sources.push('github')
  }
  if (botDiscordServers(bot).length > 0) {
    sources.push('discord')
  }
  if (botTeamsCompanies(bot).length > 0) {
    sources.push('teams')
  }
  if (botTelegramBots(bot).length > 0) {
    sources.push('telegram')
  }
  if (botLarkApps(bot).length > 0) {
    sources.push('lark')
  }
  if (botPluginAccounts(bot).length > 0) {
    sources.push('plugin')
  }
  if (bot.google === true) {
    sources.push('google')
  }
  const imessageConnected = context?.imessageConnected ?? bot.hostExternalReach?.imessage === true
  if (imessageConnected) {
    sources.push('imessage')
  }
  const hasExternalConnector = sources.length > 0
  const hasWhoCanAskOthers =
    bot.members.length > 0 ||
    (bot.shares ?? []).some((share) => share.kind === 'invite' || botShareUsable(share))
  if (hasWhoCanAskOthers) {
    sources.push('who-can-ask')
  }
  const hasExternalAutomations =
    context?.hasExternalAutomations ?? bot.hostExternalReach?.externalAutomations === true
  if (hasExternalAutomations) {
    sources.push('automation')
  }
  return {
    hasExternalReach: hasExternalConnector || hasWhoCanAskOthers || hasExternalAutomations,
    hasExternalConnector,
    hasWhoCanAskOthers,
    hasExternalAutomations,
    sources
  }
}

export function hasExternalReach(
  bot: BotExternalReachSubject,
  context?: BotExternalReachContext
): boolean {
  return describeBotExternalReach(bot, context).hasExternalReach
}

type ExternalFullAccessPermissionInput =
  | { effectiveMode: AgentChatPermissionChoice | null }
  | {
      settings?: NewChatPermissionSettings | null
      declaredModes?: readonly AgentChatPermissionMode[] | null
    }

/** True whenever a bot both has external reach and effectively runs in Full access. */
export function isExternalFullAccessRisk(
  bot: BotExternalReachSubject & Pick<Bot, 'agent' | 'permissionMode'>,
  permission: ExternalFullAccessPermissionInput,
  context?: BotExternalReachContext
): boolean {
  if (!hasExternalReach(bot, context)) {
    return false
  }
  const mode =
    'effectiveMode' in permission
      ? chatAsksNoApprovals(bot.agent)
        ? 'full-access'
        : permission.effectiveMode
      : resolveEffectiveBotPermissionMode(bot, permission.settings, permission.declaredModes)
  return mode === 'full-access'
}

type ExternalReachAutoDowngradeSubject = BotExternalReachSubject &
  Pick<
    Bot,
    | 'agent'
    | 'permissionMode'
    | 'allowExternalFullAccess'
    | 'externalReachAutoDowngradeNotice'
    | 'pendingAutoDowngradePermissionSync'
  >

type ExternalReachAutoDowngradeInput = {
  previous: ExternalReachAutoDowngradeSubject | null
  next: ExternalReachAutoDowngradeSubject
  /** Explicit permissionMode mutation in this write (`null` = reset to default). */
  explicitPermissionMode?: AgentChatPermissionMode | null
  /** Explicit owner dismissal of the one-time notice. */
  dismissNotice?: boolean
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
  previousContext?: BotExternalReachContext
  nextContext?: BotExternalReachContext
  now?: number
}

type ExternalReachAutoDowngradeResult = {
  downgraded: boolean
  permissionMode: AgentChatPermissionMode | undefined
  allowExternalFullAccess: true | undefined
  externalReachAutoDowngradeNotice: Bot['externalReachAutoDowngradeNotice']
  pendingAutoDowngradePermissionSync?: true
}

function gainReason(
  previous: BotExternalReachDescription,
  next: BotExternalReachDescription
): BotExternalReachReason {
  if (!previous.hasExternalConnector && next.hasExternalConnector) {
    return 'connector'
  }
  if (!previous.hasWhoCanAskOthers && next.hasWhoCanAskOthers) {
    return 'who-can-ask'
  }
  return 'automation'
}

/**
 * Authoritative state-transition policy for bot external reach and permission mode:
 * - Auto-downgrades to Ask for approval when a bot newly gains external reach while effectively in Full access.
 * - Preserves explicit Full-access opt-in once chosen on an externally-facing bot, and resets it on ask or full removal.
 * - Never silently downgrades legacy bots that were already externally facing before this write.
 */
export function evaluateExternalReachAutoDowngrade(
  input: ExternalReachAutoDowngradeInput
): ExternalReachAutoDowngradeResult {
  const {
    previous,
    next,
    explicitPermissionMode,
    dismissNotice,
    settings,
    declaredModes,
    previousContext,
    nextContext,
    now
  } = input
  const prevReach = previous ? describeBotExternalReach(previous, previousContext) : EMPTY_REACH
  const nextReach = describeBotExternalReach(next, nextContext)
  const baseNotice = dismissNotice ? undefined : next.externalReachAutoDowngradeNotice

  const resetToDefault = explicitPermissionMode === null
  if (!nextReach.hasExternalReach) {
    return {
      downgraded: false,
      permissionMode: next.permissionMode,
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined,
      ...(!resetToDefault &&
      explicitPermissionMode !== 'full-access' &&
      next.pendingAutoDowngradePermissionSync
        ? { pendingAutoDowngradePermissionSync: true as const }
        : {})
    }
  }

  if (explicitPermissionMode !== undefined && explicitPermissionMode !== null) {
    return {
      downgraded: false,
      permissionMode: next.permissionMode,
      allowExternalFullAccess: explicitPermissionMode === 'full-access' ? true : undefined,
      externalReachAutoDowngradeNotice: undefined,
      ...(explicitPermissionMode !== 'full-access' && next.pendingAutoDowngradePermissionSync
        ? { pendingAutoDowngradePermissionSync: true as const }
        : {})
    }
  }

  const gainedExternalReach = !prevReach.hasExternalReach && nextReach.hasExternalReach
  if (gainedExternalReach && (resetToDefault || next.allowExternalFullAccess !== true)) {
    const modes = effectiveDeclaredModes(next.agent, settings, declaredModes)
    const effective = resolveEffectiveBotPermissionMode(next, settings, modes)
    const safeMode = resolveSafeApprovalPermissionMode(next.agent, modes)
    if (effective === 'full-access' && safeMode !== null) {
      return {
        downgraded: true,
        permissionMode: safeMode,
        allowExternalFullAccess: undefined,
        externalReachAutoDowngradeNotice: {
          at: now ?? Date.now(),
          previousMode: 'full-access',
          reason: gainReason(prevReach, nextReach)
        },
        ...(previous !== null ? { pendingAutoDowngradePermissionSync: true as const } : {})
      }
    }
  }

  return {
    downgraded: false,
    permissionMode: next.permissionMode,
    allowExternalFullAccess: resetToDefault ? undefined : next.allowExternalFullAccess,
    externalReachAutoDowngradeNotice: resetToDefault ? undefined : baseNotice,
    ...(!resetToDefault && next.pendingAutoDowngradePermissionSync
      ? { pendingAutoDowngradePermissionSync: true as const }
      : {})
  }
}

/** Applies the evaluated policy fields back onto a Bot record without leaving undefined keys behind. */
export function applyExternalReachPolicy(bot: Bot, policy: ExternalReachAutoDowngradeResult): Bot {
  const {
    permissionMode: _prevMode,
    allowExternalFullAccess: _prevOptIn,
    externalReachAutoDowngradeNotice: _prevNotice,
    pendingAutoDowngradePermissionSync: _prevPendingSync,
    ...rest
  } = bot
  return {
    ...rest,
    ...(policy.permissionMode !== undefined ? { permissionMode: policy.permissionMode } : {}),
    ...(policy.allowExternalFullAccess ? { allowExternalFullAccess: true } : {}),
    ...(policy.externalReachAutoDowngradeNotice
      ? { externalReachAutoDowngradeNotice: policy.externalReachAutoDowngradeNotice }
      : {}),
    ...(policy.pendingAutoDowngradePermissionSync
      ? { pendingAutoDowngradePermissionSync: true }
      : {})
  }
}

export {
  automationExplicitPermissionMode,
  permissionModeExceedsCeiling,
  resolveAutomationRunCeiling,
  resolveBotAutomationPermissionMode,
  resolveEffectiveBotPermissionMode,
  resolveExistingChatAutomationPermission,
  resolveSafeApprovalPermissionMode
} from './bot-automation-permission-policy'
