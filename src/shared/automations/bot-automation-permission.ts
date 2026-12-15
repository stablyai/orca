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
import type { Bot } from '../bot-types'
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
      agent: Bot['agent']
    }
  | {
      kind: 'override'
      requestedMode: BotPermissionMode
      effectiveMode: BotPermissionMode
      downgradedFrom: BotPermissionMode | null
      agent: Bot['agent']
    }
  | {
      kind: 'invalid'
      rawValue: unknown
      displayValue: string
      effectiveMode: 'ask'
      agent: Bot['agent']
    }
  | {
      kind: 'blocked'
      reason: 'ineligible' | 'no-approval-agent' | 'invalid-no-approval-agent'
      agent: Bot['agent']
      requestedMode?: BotPermissionMode
      displayValue?: string
    }

/** Absent or unexpected runsIn normalizes to 'new'; only explicit 'chat' runs in an existing chat. */
export function normalizeBotRunsIn(runsIn: unknown): AutomationBotRunsIn {
  return runsIn === 'chat' ? 'chat' : 'new'
}

/** True when a bot target carries any permissionMode key (including stored malformed values like null). */
export function hasProtectedBotPermission(
  target: { permissionMode?: unknown } | null | undefined
): boolean {
  return Boolean(
    target && Object.hasOwn(target, 'permissionMode') && target.permissionMode !== undefined
  )
}

/** Only scheduled bot automations with no events, no once wait, and new-conversation runs support overrides. */
export function isEligibleForBotPermissionOverride(
  automation: BotAutomationPermissionEligibilityTarget
): boolean {
  return (
    Boolean(automation.bot) &&
    hasAutomationSchedule(automation) &&
    !automation.on?.length &&
    !automation.once &&
    normalizeBotRunsIn(automation.bot?.runsIn) === 'new'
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

/** Resolves effective permission behavior across inherited, override, invalid, and blocked states. */
export function resolveBotAutomationPermission(
  automation: Pick<Automation, 'dtstart' | 'on' | 'once'> & {
    bot?: Pick<AutomationBotTarget, 'runsIn' | 'agentSetup'> & { permissionMode?: unknown }
  },
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode'>
): BotAutomationPermissionResolution {
  const runsIn = normalizeBotRunsIn(automation.bot?.runsIn)
  const agent = automation.bot
    ? botAutomationSetup({ runsIn, agentSetup: automation.bot.agentSetup }, bot).agent
    : bot.agent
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
 * - Switching bots drops any prior permissionMode unless the new target explicitly sets a valid one.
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
  const incomingHas =
    Object.hasOwn(incoming, 'permissionMode') && incoming.permissionMode !== undefined
  if (current.botId !== incoming.botId) {
    if (incomingHas && incoming.permissionMode !== null) {
      next.permissionMode = incoming.permissionMode
    }
    return next
  }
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
 * - Clearing a previously protected permission sends explicit `permissionMode: null`.
 * - Preserving an unrecognized stored value omits `permissionMode` so the host keeps it intact.
 */
export function botTargetForUpdate(
  saved: AutomationBotTarget | undefined,
  next: AutomationBotTarget
): AutomationBotTarget {
  const savedHas = hasProtectedBotPermission(saved)
  const nextHas = hasProtectedBotPermission(next)
  const sameBot = saved !== undefined && saved.botId === next.botId
  if (!nextHas) {
    const rest: AutomationBotTarget = { ...next }
    delete rest.permissionMode
    return sameBot && savedHas ? { ...rest, permissionMode: null } : rest
  }
  const raw: unknown = next.permissionMode
  if (!isAgentChatPermissionMode(raw)) {
    const rest: AutomationBotTarget = { ...next }
    delete rest.permissionMode
    return rest
  }
  return { ...next, permissionMode: raw }
}

/** Read-only CLI summary of a bot automation's permission state without throwing on malformed stored values. */
export function formatBotAutomationPermissionSummary(
  automation: Pick<Automation, 'agentId' | 'bot' | 'dtstart' | 'on' | 'once'>
): string {
  const target = automation.bot
  if (!target || !hasProtectedBotPermission(target)) {
    return 'permissions: inherit from bot'
  }
  const raw: unknown = target.permissionMode
  const valid = isAgentChatPermissionMode(raw)
  const display = valid ? raw : terminalSafeLine(formatUnknownPermissionValue(raw))
  const effectiveAgent =
    target.runsIn === 'new' && target.agentSetup ? target.agentSetup.agent : automation.agentId
  if (!isEligibleForBotPermissionOverride(automation)) {
    return `permissions: blocked (${display} — only scheduled new-conversation runs support overrides; clear in Orca app)`
  }
  const support = agentChatPermissionModes(effectiveAgent)
  if (!valid) {
    return support
      ? `permissions: invalid (${display} — restricted to ask; clear in Orca app)`
      : `permissions: blocked (invalid ${display} — ${effectiveAgent} asks no approvals; clear in Orca app)`
  }
  if (!support) {
    return raw === 'full-access'
      ? `permissions: ${raw} (override)`
      : `permissions: blocked (${raw} — ${effectiveAgent} asks no approvals; clear in Orca app)`
  }
  const effective = savedChatPermissionMode(support, raw)
  return effective === raw
    ? `permissions: ${raw} (override)`
    : `permissions: ${raw} (override -> ${effective})`
}
