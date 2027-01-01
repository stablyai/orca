// Permission ceiling resolution for bot automations across new conversations and existing chats.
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
import { automationCanonicalLaunchSetup } from '../../automations/launch/automation-canonical-launch-setup'
import { automationArgumentChoices } from '../../automations/launch/automation-launch-choices'
import type { Bot } from '../../bot-types'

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

export function effectiveDeclaredModes(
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

export function resolveAutomationRunCeiling(input: {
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
  const mappedExplicit = isAgentChatPermissionMode(explicitPermissionMode)
    ? newChatPermissionMode(bot.agent, explicitPermissionMode, modes)
    : explicitPermissionMode
  // Keep a narrower explicit requirement (e.g. `ask` on Pi/Aug) instead of widening back to the bot's mode.
  const effectiveExplicit =
    mappedExplicit && !permissionModeExceedsCeiling(mappedExplicit, explicitPermissionMode)
      ? mappedExplicit
      : explicitPermissionMode
  if (!permissionModeExceedsCeiling(effectiveExplicit, botEffective)) {
    return effectiveExplicit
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
  ceilingBot?: Pick<Bot, 'agent' | 'permissionMode'>
  chatAgent: string
  chatPermissionMode: string | undefined
  explicitPermissionMode?: AgentChatPermissionChoice
  settings?: NewChatPermissionSettings | null
  declaredModes?: readonly AgentChatPermissionMode[] | null
  botDeclaredModes?: readonly AgentChatPermissionMode[] | null
  ceilingDeclaredModes?: readonly AgentChatPermissionMode[] | null
}): AgentChatPermissionMode | 'unsupported' | null {
  const runCeiling = resolveAutomationRunCeiling({
    bot: input.bot,
    ceilingBot: input.ceilingBot,
    explicitPermissionMode: input.explicitPermissionMode,
    settings: input.settings,
    declaredModes: input.botDeclaredModes,
    ceilingDeclaredModes: input.ceilingDeclaredModes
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
