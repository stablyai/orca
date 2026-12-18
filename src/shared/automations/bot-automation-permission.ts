import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-support'
import { hasAutomationSchedule } from '../automation-event-triggers'
import { terminalSafeLine } from '../terminal/output/terminal-safe-text'
import type {
  AutomationBotRunsIn,
  AutomationBotTarget,
  BotPermissionMode
} from '../automation-bot-target'
import { isBotAgent, type Bot } from '../bot-types'
import { botAutomationSetup } from '../bots/bot-agent-setup'
import type { Automation } from './automation-definition'

export type { BotPermissionMode }

export type BotAutomationPermissionEligibilityTarget = Pick<
  Automation,
  'dtstart' | 'on' | 'once'
> & {
  bot?: Pick<AutomationBotTarget, 'runsIn'> & { permissionMode?: unknown }
}

export type BotAutomationPermissionResolution =
  | {
      kind: 'inherited'
      effectiveMode: BotPermissionMode | undefined
      agent: string
    }
  | {
      kind: 'override'
      requestedMode: BotPermissionMode
      effectiveMode: BotPermissionMode
      downgradedFrom: BotPermissionMode | null
      agent: string
    }
  | {
      kind: 'invalid'
      rawValue: unknown
      displayValue: string
      effectiveMode: 'ask'
      agent: string
    }
  | {
      kind: 'blocked'
      reason: 'ineligible' | 'no-approval-agent' | 'invalid-no-approval-agent'
      agent: string
      requestedMode?: BotPermissionMode
      displayValue?: string
    }

/** Legacy baseline normalization for unprotected runs; only explicit 'chat' runs in an existing chat. */
export function normalizeBotRunsIn(runsIn: unknown): AutomationBotRunsIn {
  return runsIn === 'chat' ? 'chat' : 'new'
}

/** True only when runsIn is omitted or explicitly 'new'; explicit unknown values return false. */
export function isNewBotRunsIn(runsIn: unknown): boolean {
  return runsIn === undefined || runsIn === 'new'
}

/** Fills an omitted runsIn as 'new' without coercing explicit unknown non-empty values. */
export function withDefaultBotRunsIn<T extends { runsIn?: unknown }>(target: T): T {
  return target.runsIn === undefined ? { ...target, runsIn: 'new' } : target
}

/** True when a bot target carries any permissionMode key (including stored malformed values like null). */
export function hasProtectedBotPermission(
  target: { permissionMode?: unknown } | null | undefined
): boolean {
  return Boolean(
    target && Object.hasOwn(target, 'permissionMode') && target.permissionMode !== undefined
  )
}

/** Only scheduled bot automations with no events, no once wait, and omitted-or-'new' runsIn support overrides. */
export function isEligibleForBotPermissionOverride(
  automation: BotAutomationPermissionEligibilityTarget
): boolean {
  return (
    Boolean(automation.bot) &&
    hasAutomationSchedule(automation) &&
    !automation.on?.length &&
    !automation.once &&
    isNewBotRunsIn(automation.bot?.runsIn)
  )
}

/** Safely renders any persisted unknown/malformed permissionMode without throwing on exotic objects. */
export function formatUnknownPermissionValue(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim() ? value : '(empty)'
  }
  if (value === null) {
    return 'null'
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? '[invalid]'
  } catch {
    return '[invalid]'
  }
}

function resolveEffectiveBotAgent(
  target: (Pick<AutomationBotTarget, 'agentSetup'> & { runsIn?: unknown }) | undefined,
  bot: { agent: string; launch?: Bot['launch'] }
): string {
  if (!target) {
    return bot.agent
  }
  // Only omitted or explicit 'new' runs in a fresh conversation eligible for agentSetup.
  const runsIn: AutomationBotRunsIn = isNewBotRunsIn(target.runsIn) ? 'new' : 'chat'
  if (isBotAgent(bot.agent)) {
    return botAutomationSetup(
      { runsIn, agentSetup: target.agentSetup },
      { agent: bot.agent, launch: bot.launch }
    ).agent
  }
  if (runsIn === 'new' && target.agentSetup && isBotAgent(target.agentSetup.agent)) {
    return target.agentSetup.agent
  }
  return bot.agent
}

/** Resolves effective permission behavior across inherited, override, invalid, and blocked states. */
export function resolveBotAutomationPermission(
  automation: Pick<Automation, 'dtstart' | 'on' | 'once'> & {
    bot?: Pick<AutomationBotTarget, 'runsIn' | 'agentSetup'> & { permissionMode?: unknown }
  },
  bot: Pick<Bot, 'launch' | 'permissionMode'> & { agent: string }
): BotAutomationPermissionResolution {
  const agent = resolveEffectiveBotAgent(automation.bot, bot)
  if (!hasProtectedBotPermission(automation.bot)) {
    return { kind: 'inherited', effectiveMode: bot.permissionMode, agent }
  }
  const raw = automation.bot?.permissionMode
  if (!isEligibleForBotPermissionOverride(automation)) {
    return {
      kind: 'blocked',
      reason: 'ineligible',
      agent,
      ...(isAgentChatPermissionMode(raw)
        ? { requestedMode: raw }
        : { displayValue: formatUnknownPermissionValue(raw) })
    }
  }
  const support = agentChatPermissionModes(agent)
  if (!isAgentChatPermissionMode(raw)) {
    const displayValue = formatUnknownPermissionValue(raw)
    if (!support) {
      return { kind: 'blocked', reason: 'invalid-no-approval-agent', agent, displayValue }
    }
    return { kind: 'invalid', rawValue: raw, displayValue, effectiveMode: 'ask', agent }
  }
  if (!support) {
    if (raw === 'full-access') {
      return {
        kind: 'override',
        requestedMode: raw,
        effectiveMode: 'full-access',
        downgradedFrom: null,
        agent
      }
    }
    return { kind: 'blocked', reason: 'no-approval-agent', agent, requestedMode: raw }
  }
  const effectiveMode: AgentChatPermissionMode = savedChatPermissionMode(support, raw)
  return {
    kind: 'override',
    requestedMode: raw,
    effectiveMode,
    downgradedFrom: effectiveMode !== raw ? raw : null,
    agent
  }
}

export function sameBotPermissionMode(
  left: { permissionMode?: unknown } | undefined,
  right: { permissionMode?: unknown } | undefined
): boolean {
  const leftHas = hasProtectedBotPermission(left)
  const rightHas = hasProtectedBotPermission(right)
  if (!leftHas && !rightHas) {
    return true
  }
  if (!leftHas || !rightHas) {
    return false
  }
  return Object.is(left?.permissionMode, right?.permissionMode)
}

/**
 * Merges incoming permissionMode against current stored target:
 * - Switching bots always drops any prior permissionMode so old authorization never carries over.
 * - Omitted preserves the stored key verbatim (including malformed values such as null).
 * - Explicit null clears the key only when `allowClear` is authorized; internal rewrites preserve stored values.
 */
export function mergeBotTargetPermission(
  current: AutomationBotTarget,
  incoming: AutomationBotTarget,
  options: { allowClear: boolean }
): AutomationBotTarget {
  const next: AutomationBotTarget = { ...incoming }
  delete next.permissionMode
  if (current.botId !== incoming.botId) {
    return next
  }
  const incomingHas =
    Object.hasOwn(incoming, 'permissionMode') && incoming.permissionMode !== undefined
  if (incomingHas) {
    if (incoming.permissionMode === null) {
      if (!options.allowClear && hasProtectedBotPermission(current)) {
        next.permissionMode = current.permissionMode
      }
    } else {
      next.permissionMode = incoming.permissionMode
    }
    return next
  }
  if (hasProtectedBotPermission(current)) {
    next.permissionMode = current.permissionMode
  }
  return next
}

/**
 * Builds the wire `bot` update patch from a saved target and edited target draft:
 * - Fills omitted runsIn as 'new' without rewriting unknown non-empty values.
 * - Clearing a previously protected permission sends explicit `permissionMode: null`.
 * - Preserving an unrecognized stored value omits `permissionMode` so the host keeps it intact.
 */
export function botTargetForUpdate(
  saved: AutomationBotTarget | undefined,
  next: AutomationBotTarget
): AutomationBotTarget {
  const normalized = withDefaultBotRunsIn(next)
  const savedHas = hasProtectedBotPermission(saved)
  const nextHas = hasProtectedBotPermission(normalized)
  const sameBot = saved !== undefined && saved.botId === normalized.botId
  if (!nextHas) {
    const rest: AutomationBotTarget = { ...normalized }
    delete rest.permissionMode
    return sameBot && savedHas ? { ...rest, permissionMode: null } : rest
  }
  const raw: unknown = normalized.permissionMode
  if (!isAgentChatPermissionMode(raw)) {
    const rest: AutomationBotTarget = { ...normalized }
    delete rest.permissionMode
    return rest
  }
  return { ...normalized, permissionMode: raw }
}

/** Read-only CLI summary of a bot automation's permission state sharing the runtime resolver. */
export function formatBotAutomationPermissionSummary(
  automation: Pick<Automation, 'agentId' | 'bot' | 'dtstart' | 'on' | 'once'>
): string {
  const resolved = resolveBotAutomationPermission(automation, {
    agent: automation.agentId,
    permissionMode: undefined
  })
  if (resolved.kind === 'inherited') {
    return 'permissions: inherit from bot'
  }
  if (resolved.kind === 'override') {
    return resolved.downgradedFrom
      ? `permissions: ${resolved.requestedMode} (override -> ${resolved.effectiveMode})`
      : `permissions: ${resolved.requestedMode} (override)`
  }
  if (resolved.kind === 'invalid') {
    const display = terminalSafeLine(resolved.displayValue)
    return `permissions: invalid (${display} — restricted to ask; clear in Orca app)`
  }
  const display = resolved.requestedMode ?? terminalSafeLine(resolved.displayValue ?? '[invalid]')
  if (resolved.reason === 'ineligible') {
    return `permissions: blocked (${display} — only scheduled new-conversation runs support overrides; clear in Orca app)`
  }
  if (resolved.reason === 'invalid-no-approval-agent') {
    return `permissions: blocked (invalid ${display} — ${resolved.agent} asks no approvals; clear in Orca app)`
  }
  return `permissions: blocked (${display} — ${resolved.agent} asks no approvals; clear in Orca app)`
}
