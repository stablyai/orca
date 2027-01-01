// Single authoritative policy for externally-facing bots: external-reach detection,
// auto-downgrade to Ask for approval on external attach, risky-pairing detection,
// scheduled external-input automation permissions, and explicit Full-access opt-in.
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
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
import { automationCanonicalLaunchSetup } from '../../automations/launch/automation-canonical-launch-setup'
import { automationArgumentChoices } from '../../automations/launch/automation-launch-choices'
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

/** Explicit permission mode configured on the automation itself (argument-backed choice before stored preference). */
export function automationExplicitPermissionMode(
  automation: Pick<
    Automation,
    'launchPreferences' | 'launchSetup' | 'agentArgs' | 'extraAgentArgs'
  > & { agentId?: Automation['agentId'] },
  fallbackAgentId?: Automation['agentId']
): AgentChatPermissionChoice | undefined {
  const setup = automationCanonicalLaunchSetup(automation)
  const resolvedAgent = automation.agentId ?? fallbackAgentId
  const argSource = setup.agentArgs ?? setup.extraAgentArgs
  const fromArgs =
    resolvedAgent && isTuiAgent(resolvedAgent) && argSource
      ? automationArgumentChoices(resolvedAgent, argSource).sourceChoices.permissionMode
      : undefined
  return fromArgs ?? setup.launchPreferences?.permissionMode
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

  if (explicitPermissionMode !== undefined && explicitPermissionMode !== null) {
    return {
      downgraded: false,
      permissionMode: next.permissionMode,
      allowExternalFullAccess: explicitPermissionMode === 'full-access' ? true : undefined,
      externalReachAutoDowngradeNotice: undefined
    }
  }

  const resetToDefault = explicitPermissionMode === null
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
        }
      }
    }
  }

  return {
    downgraded: false,
    permissionMode: next.permissionMode,
    allowExternalFullAccess: resetToDefault ? undefined : next.allowExternalFullAccess,
    externalReachAutoDowngradeNotice: resetToDefault ? undefined : baseNotice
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

function mapModeWithinCeiling(
  agent: string,
  ceiling: AgentChatPermissionChoice,
  modes: readonly AgentChatPermissionMode[] | null | undefined
): AgentChatPermissionMode | null {
  if (isAgentChatPermissionMode(ceiling)) {
    const mapped = newChatPermissionMode(agent, ceiling, modes)
    if (
      mapped &&
      isAgentChatPermissionMode(mapped) &&
      !permissionModeExceedsCeiling(mapped, ceiling)
    ) {
      return mapped
    }
  }
  const safeMode = resolveSafeApprovalPermissionMode(agent, modes)
  return safeMode && !permissionModeExceedsCeiling(safeMode, ceiling) ? safeMode : null
}

function resolveAutomationRunCeiling(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode'>
  ceilingBot?: Pick<Bot, 'agent' | 'permissionMode'>
  explicitPermissionMode?: AgentChatPermissionChoice
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
  ceilingDeclaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionChoice | null {
  const { bot, ceilingBot, explicitPermissionMode, settings, declaredModes, ceilingDeclaredModes } =
    input
  const modes = effectiveDeclaredModes(bot.agent, settings, declaredModes)
  let botEffective = resolveEffectiveBotPermissionMode(bot, settings, modes)
  if (ceilingBot && ceilingBot.agent !== bot.agent) {
    const originModes = effectiveDeclaredModes(ceilingBot.agent, settings, ceilingDeclaredModes)
    const originCeiling = resolveEffectiveBotPermissionMode(ceilingBot, settings, originModes)
    if (
      originCeiling !== null &&
      (botEffective === null || permissionModeExceedsCeiling(botEffective, originCeiling))
    ) {
      botEffective = mapModeWithinCeiling(bot.agent, originCeiling, modes) ?? originCeiling
    }
  }
  if (explicitPermissionMode === undefined) {
    return botEffective
  }
  const resolvedExplicit = isAgentChatPermissionMode(explicitPermissionMode)
    ? newChatPermissionMode(bot.agent, explicitPermissionMode, modes)
    : explicitPermissionMode
  if (resolvedExplicit && !permissionModeExceedsCeiling(resolvedExplicit, botEffective)) {
    return resolvedExplicit
  }
  return botEffective
}

/**
 * Resolves the starting permission mode for a bot run or automation:
 * - Never wider than the bot's own effective permission mode (including across cross-agent `agentSetup`).
 * - Honors a narrower explicit automation-level permission mode (e.g. `ask` on a Full-access bot).
 * - Does not silently override pre-existing Full-access bots on upgrade; newly externally-facing bots
 *   are switched to `ask` on the bot record itself when they gain external reach.
 */
export function resolveBotAutomationPermissionMode(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode'>
  ceilingBot?: Pick<Bot, 'agent' | 'permissionMode'>
  automation?: Pick<
    Automation,
    'launchPreferences' | 'launchSetup' | 'agentArgs' | 'extraAgentArgs'
  > & { agentId?: Automation['agentId'] }
  explicitPermissionMode?: AgentChatPermissionChoice
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
  ceilingDeclaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionChoice | undefined {
  const { bot, ceilingBot, automation, settings, declaredModes, ceilingDeclaredModes } = input
  const modes = effectiveDeclaredModes(bot.agent, settings, declaredModes)
  const explicit =
    input.explicitPermissionMode ??
    (automation ? automationExplicitPermissionMode(automation, bot.agent) : undefined)
  if (explicit !== undefined || (ceilingBot && ceilingBot.agent !== bot.agent)) {
    const resolved = resolveAutomationRunCeiling({
      bot,
      ceilingBot,
      explicitPermissionMode: explicit,
      settings,
      declaredModes: modes,
      ceilingDeclaredModes
    })
    if (explicit !== undefined) {
      return resolved ?? undefined
    }
    const runDefault = resolveEffectiveBotPermissionMode(bot, settings, modes)
    if (resolved && runDefault && permissionModeExceedsCeiling(runDefault, resolved)) {
      return resolved
    }
  }
  if (!bot.permissionMode) {
    return undefined
  }
  return newChatPermissionMode(bot.agent, bot.permissionMode, modes) ?? undefined
}

/**
 * Resolves the permission mode that must be applied to an existing chat before an automation delivers
 * a prompt into it:
 * - `null` when the chat's current effective permission is already within the bot/automation ceiling.
 * - `AgentChatPermissionMode` when the chat is wider than the ceiling and must be narrowed first.
 * - `'unsupported'` when the chat is wider than the ceiling and its agent has no mode within the ceiling.
 */
export function resolveExistingChatAutomationPermission(input: {
  bot: Pick<Bot, 'agent' | 'permissionMode'>
  chatAgent: string
  chatPermissionMode: string | undefined
  explicitPermissionMode?: AgentChatPermissionChoice
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
  botDeclaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionMode | 'unsupported' | null {
  const runCeiling = resolveAutomationRunCeiling({
    bot: input.bot,
    explicitPermissionMode: input.explicitPermissionMode,
    settings: input.settings,
    declaredModes: input.botDeclaredModes
  })
  if (runCeiling === null || runCeiling === 'full-access') {
    return null
  }
  const chatModes = effectiveDeclaredModes(input.chatAgent, input.settings, input.declaredModes)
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
          chatModes
        )
  if (currentMode === null || !permissionModeExceedsCeiling(currentMode, runCeiling)) {
    return null
  }
  return mapModeWithinCeiling(input.chatAgent, runCeiling, chatModes) ?? 'unsupported'
}
