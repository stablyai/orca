import type { Bot } from '../bot-types'
import { botLaunchSeedOptions, type BotLaunch } from './chats/bot-launch'
import {
  botModelRelayBackupSetups,
  botModelRelayDefaultEffort,
  botModelRelayPrimarySetup,
  type RelaySlot,
  type RelaySlotSetup
} from './bot-model-relay'
import type { ModelRelayOverride } from './bot-model-relay-state'

export type RelayRunSelection = {
  agent: string
  options?: Readonly<Record<string, string>>
}

/** True when the bot has a relay chain (any configured backup, auto relay on, or active backup slot). */
export function botHasModelRelayChain(
  bot: Pick<Bot, 'modelRelay'> | null | undefined,
  activeSlot?: RelaySlot
): boolean {
  if (activeSlot !== undefined && activeSlot > 1) {
    return true
  }
  if (!bot?.modelRelay) {
    return false
  }
  return bot.modelRelay.enabled || botModelRelayBackupSetups(bot.modelRelay, true).length > 0
}

function allConfiguredRelaySlots(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>
): RelaySlotSetup[] {
  return [botModelRelayPrimarySetup(bot), ...botModelRelayBackupSetups(bot.modelRelay, true)]
}

function slotLaunchOptions(slot: Pick<RelaySlotSetup, 'launch'>): Record<string, string> {
  return slot.launch?.options ?? {}
}

function matchesModel(slot: Pick<RelaySlotSetup, 'launch'>, runModel: string | undefined): boolean {
  const slotModel = slot.launch?.model
  return (slotModel ?? undefined) === (runModel || undefined)
}

function matchesOptionsExact(
  slot: Pick<RelaySlotSetup, 'launch'>,
  runOptions: Readonly<Record<string, string>>
): boolean {
  const expected = slotLaunchOptions(slot)
  if ((expected.effort ?? undefined) !== (runOptions.effort || undefined)) {
    return false
  }
  for (const [key, value] of Object.entries(expected)) {
    if (runOptions[key] !== value) {
      return false
    }
  }
  return true
}

function matchesOptionsEffortCompatible(
  slot: Pick<RelaySlotSetup, 'agent' | 'launch'>,
  runOptions: Readonly<Record<string, string>>
): boolean {
  const expected = slotLaunchOptions(slot)
  const slotEffort = expected.effort
  const runEffort = runOptions.effort || undefined
  if (slotEffort !== undefined && runEffort !== undefined && slotEffort !== runEffort) {
    return false
  }
  if (slotEffort === undefined && runEffort !== undefined) {
    const defaultEffort = botModelRelayDefaultEffort(slot.agent, slot.launch?.model)
    if (defaultEffort === undefined || runEffort !== defaultEffort) {
      return false
    }
  }
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'effort') {
      continue
    }
    if (runOptions[key] !== value) {
      return false
    }
  }
  return true
}

/** Matches a chat's active or staged (agent, model, effort) against every configured relay slot.
 *  Returns null when no slot matches (out-of-chain temporary override). */
export function botModelRelayMatchedSlot(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  run: RelayRunSelection | null | undefined
): RelaySlot | null {
  if (!run) {
    return null
  }
  const slots = allConfiguredRelaySlots(bot)
  const runOptions = run.options ?? {}
  const runModel = runOptions.model
  const exact = slots.find(
    (slot) =>
      slot.agent === run.agent &&
      matchesModel(slot, runModel) &&
      matchesOptionsExact(slot, runOptions)
  )
  if (exact) {
    return exact.slot
  }
  const compatible = slots.find(
    (slot) =>
      slot.agent === run.agent &&
      matchesModel(slot, runModel) &&
      matchesOptionsEffortCompatible(slot, runOptions)
  )
  return compatible?.slot ?? null
}

/** Matches a persisted temporary override against the bot's current relay slots. */
export function botModelRelayOverrideMatchedSlot(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  override: Pick<ModelRelayOverride, 'agent' | 'launch'> | null | undefined
): RelaySlot | null {
  if (!override) {
    return null
  }
  return botModelRelayMatchedSlot(bot, {
    agent: override.agent,
    options: botLaunchSeedOptions(override.launch)
  })
}

export function sameRelayOverride(
  left: Pick<ModelRelayOverride, 'agent' | 'launch' | 'sessionId'> | undefined,
  right: Pick<ModelRelayOverride, 'agent' | 'launch' | 'sessionId'> | undefined
): boolean {
  if (!left || !right) {
    return left === right
  }
  const norm = (launch: BotLaunch | undefined) => [
    launch?.model ?? null,
    Object.entries(launch?.options ?? {}).sort(([a], [b]) => a.localeCompare(b))
  ]
  return (
    left.agent === right.agent &&
    left.sessionId === right.sessionId &&
    JSON.stringify(norm(left.launch)) === JSON.stringify(norm(right.launch))
  )
}
