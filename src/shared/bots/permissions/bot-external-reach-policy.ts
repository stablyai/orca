// Single authoritative policy for externally-facing bots: external-reach detection,
// auto-downgrade to Ask for approval on external attach, risky-pairing detection,
// scheduled external-input automation permissions, and explicit Full-access opt-in.
import {
  accessRank,
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode,
  type NewChatPermissionSettings
} from '../../agent-launch/permissions/agent-chat-permission-mode'
import {
  chatAsksNoApprovals,
  structuredAgentPermissionModes
} from '../../agent-launch/permissions/agent-chat-permission-support'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun } from '../../automations/history/automation-run'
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

/** Explicit permission mode configured on the automation itself, if any. */
export function automationExplicitPermissionMode(
  automation: Pick<Automation, 'launchPreferences' | 'launchSetup'>
): AgentChatPermissionChoice | undefined {
  return (
    automation.launchPreferences?.permissionMode ??
    automation.launchSetup?.launchPreferences?.permissionMode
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

/** Maps an agent to Ask for approval (or its closest approval-requiring mode), or null if it has none. */
export function resolveSafeApprovalPermissionMode(
  agent: string,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionMode | null {
  if (chatAsksNoApprovals(agent)) {
    return null
  }
  const support = structuredAgentPermissionModes(agent, declaredModes)
  if (!support) {
    return null
  }
  if (support.modes.includes('ask')) {
    return 'ask'
  }
  return (
    AGENT_CHAT_PERMISSION_MODES.find(
      (mode) => mode !== 'full-access' && support.modes.includes(mode)
    ) ?? null
  )
}

function effectiveDeclaredModes(
  agent: string,
  settings?: NewChatPermissionSettings | null,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): readonly AgentChatPermissionMode[] | null | undefined {
  if (declaredModes !== undefined) {
    return declaredModes
  }
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  if (!custom) {
    return undefined
  }
  if (custom.permissionModes) {
    return AGENT_CHAT_PERMISSION_MODES.filter((mode) => Boolean(custom.permissionModes?.[mode]))
  }
  return ['ask', 'full-access']
}

/** True when `requested` asks for strictly more access than `ceiling`. `'own'` has no rank so only Full access covers it. */
export function permissionModeExceedsCeiling(
  requested: AgentChatPermissionChoice,
  ceiling: AgentChatPermissionChoice | null
): boolean {
  if (ceiling === 'full-access') {
    return false
  }
  if (requested === 'own') {
    return true
  }
  if (!ceiling || ceiling === 'own') {
    return requested !== 'ask'
  }
  return accessRank(requested) > accessRank(ceiling)
}

/** Effective starting permission mode for a bot's conversations, including host defaults. */
export function resolveEffectiveBotPermissionMode(
  bot: Pick<Bot, 'agent' | 'permissionMode'>,
  settings?: NewChatPermissionSettings | null,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionChoice | null {
  if (chatAsksNoApprovals(bot.agent)) {
    return 'full-access'
  }
  const modes = effectiveDeclaredModes(bot.agent, settings, declaredModes)
  if (bot.permissionMode) {
    return newChatPermissionMode(bot.agent, bot.permissionMode, modes)
  }
  return newChatPermissionModeForSettings(bot.agent, settings, modes)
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
    'agent' | 'permissionMode' | 'allowExternalFullAccess' | 'externalReachAutoDowngradeNotice'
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

  if (!nextReach.hasExternalReach) {
    return {
      downgraded: false,
      permissionMode: next.permissionMode,
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    }
  }

  if (explicitPermissionMode !== undefined) {
    return {
      downgraded: false,
      permissionMode: next.permissionMode,
      allowExternalFullAccess: explicitPermissionMode === 'full-access' ? true : undefined,
      externalReachAutoDowngradeNotice: undefined
    }
  }

  const gainedExternalReach = !prevReach.hasExternalReach && nextReach.hasExternalReach
  if (gainedExternalReach && next.allowExternalFullAccess !== true) {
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
        }
      }
    }
  }

  return {
    downgraded: false,
    permissionMode: next.permissionMode,
    allowExternalFullAccess: next.allowExternalFullAccess,
    externalReachAutoDowngradeNotice: baseNotice
  }
}

/** Applies the evaluated policy fields back onto a Bot record without leaving undefined keys behind. */
export function applyExternalReachPolicy(bot: Bot, policy: ExternalReachAutoDowngradeResult): Bot {
  const {
    permissionMode: _prevMode,
    allowExternalFullAccess: _prevOptIn,
    externalReachAutoDowngradeNotice: _prevNotice,
    ...rest
  } = bot
  return {
    ...rest,
    ...(policy.permissionMode !== undefined ? { permissionMode: policy.permissionMode } : {}),
    ...(policy.allowExternalFullAccess ? { allowExternalFullAccess: true } : {}),
    ...(policy.externalReachAutoDowngradeNotice
      ? { externalReachAutoDowngradeNotice: policy.externalReachAutoDowngradeNotice }
      : {})
  }
}

function computeBotAutomationCeiling(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'allowExternalFullAccess'>
  consumesExternal: boolean
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionChoice | null {
  const { bot, consumesExternal, settings, declaredModes } = input
  const modes = effectiveDeclaredModes(bot.agent, settings, declaredModes)
  const effective = resolveEffectiveBotPermissionMode(bot, settings, modes)
  if (consumesExternal && bot.allowExternalFullAccess !== true) {
    const safeMode = resolveSafeApprovalPermissionMode(bot.agent, modes)
    if (effective === 'full-access' && safeMode !== null) {
      return safeMode
    }
  }
  return effective
}

/**
 * Resolves the starting permission mode for a bot run or automation:
 * - Honors an owner-authorized explicit automation-level override first.
 * - Bounds non-owner-authorized explicit overrides by the bot's effective / external-input ceiling.
 * - For external-input automations/runs, defaults Full access down to Ask for approval unless the
 *   bot explicitly opted into `allowExternalFullAccess`.
 */
export function resolveBotAutomationPermissionMode(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'allowExternalFullAccess'>
  automation?: Pick<Automation, 'bot' | 'on' | 'launchPreferences' | 'launchSetup'>
  run?: Pick<AutomationRun, 'event'>
  externalInput?: boolean
  explicitPermissionMode?: AgentChatPermissionChoice
  explicitPermissionModeOwnerAuthorized?: boolean
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionChoice | undefined {
  const { bot, automation, run, settings, declaredModes } = input
  const modes = effectiveDeclaredModes(bot.agent, settings, declaredModes)
  const explicit =
    input.explicitPermissionMode ??
    (automation ? automationExplicitPermissionMode(automation) : undefined)
  const ownerAuthorized =
    input.explicitPermissionModeOwnerAuthorized ??
    automation?.bot?.permissionOverrideAuthorized === true
  const consumesExternal =
    input.externalInput === true ||
    (automation ? automationConsumesExternalInput(automation, run) : run?.event !== undefined)
  const ceiling = computeBotAutomationCeiling({
    bot,
    consumesExternal,
    settings,
    declaredModes: modes
  })
  if (explicit !== undefined) {
    const resolvedExplicit =
      (isAgentChatPermissionMode(explicit)
        ? newChatPermissionMode(bot.agent, explicit, modes)
        : explicit) ?? undefined
    if (ownerAuthorized) {
      return resolvedExplicit
    }
    if (resolvedExplicit && permissionModeExceedsCeiling(resolvedExplicit, ceiling)) {
      return ceiling ?? undefined
    }
    return resolvedExplicit
  }
  if (consumesExternal && bot.allowExternalFullAccess !== true) {
    const safeMode = resolveSafeApprovalPermissionMode(bot.agent, modes)
    if (
      resolveEffectiveBotPermissionMode(bot, settings, modes) === 'full-access' &&
      safeMode !== null
    ) {
      return safeMode
    }
  }
  if (!bot.permissionMode) {
    return undefined
  }
  return newChatPermissionMode(bot.agent, bot.permissionMode, modes) ?? undefined
}

/**
 * Resolves the safe approval mode that must be applied to an existing chat before an external-input
 * automation delivers a prompt into it, or `null` when the chat's current mode is already allowed.
 */
export function resolveExistingChatAutomationPermission(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'allowExternalFullAccess'>
  chatAgent: string
  chatPermissionMode: string | undefined
  externalInput?: boolean
  explicitPermissionMode?: AgentChatPermissionChoice
  explicitPermissionModeOwnerAuthorized?: boolean
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionMode | null {
  if (!input.externalInput) {
    return null
  }
  const modes = effectiveDeclaredModes(input.chatAgent, input.settings, input.declaredModes)
  const safeMode = resolveSafeApprovalPermissionMode(input.chatAgent, modes)
  const currentMode: AgentChatPermissionChoice | null =
    input.chatPermissionMode === 'own'
      ? 'own'
      : resolveEffectiveBotPermissionMode(
          {
            agent: input.chatAgent,
            permissionMode: isAgentChatPermissionMode(input.chatPermissionMode)
              ? input.chatPermissionMode
              : undefined
          },
          input.settings,
          modes
        )
  const { explicitPermissionMode, explicitPermissionModeOwnerAuthorized } = input
  if (explicitPermissionMode !== undefined && explicitPermissionModeOwnerAuthorized === true) {
    if (explicitPermissionMode === 'full-access' || explicitPermissionMode === 'own') {
      return null
    }
    if (currentMode !== null && permissionModeExceedsCeiling(currentMode, explicitPermissionMode)) {
      const target = newChatPermissionMode(input.chatAgent, explicitPermissionMode, modes)
      return target && isAgentChatPermissionMode(target) ? target : safeMode
    }
    return null
  }
  if (input.bot.allowExternalFullAccess === true) {
    if (
      explicitPermissionMode !== undefined &&
      isAgentChatPermissionMode(explicitPermissionMode) &&
      currentMode !== null &&
      permissionModeExceedsCeiling(currentMode, explicitPermissionMode)
    ) {
      const target = newChatPermissionMode(input.chatAgent, explicitPermissionMode, modes)
      return target && isAgentChatPermissionMode(target) ? target : safeMode
    }
    return null
  }
  if (safeMode === null) {
    return null
  }
  if (currentMode === 'full-access' || currentMode === 'own') {
    return safeMode
  }
  return null
}
