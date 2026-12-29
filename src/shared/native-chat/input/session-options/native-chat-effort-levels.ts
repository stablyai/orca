import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../native-chat-session-options'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../agent-launch/picker/agent-launch-picker-text-action'
import { orderEffortLevels } from '../../../agent-session/options/view/effort-level-order'

/** Ultracode is a mode beside the level, stored in the same value. Alone it means Extra high with the mode on. */
export const ULTRACODE_EFFORT = 'ultracode'
const ULTRACODE_LEVEL_PREFIX = `${ULTRACODE_EFFORT}:`
const ULTRACODE_OWN_LEVEL = 'xhigh'

/** The agent's own level with Ultracode off: what a running chat, which cannot unset its effort, sends. */
export const AGENT_DEFAULT_EFFORT = 'default'
/** Ultracode on with no level chosen; hosts that run the mode at any level offer it. */
export const ULTRACODE_DEFAULT_EFFORT = `${ULTRACODE_LEVEL_PREFIX}${AGENT_DEFAULT_EFFORT}`

/** Effort set by a recipe's own Arguments: a state to show, never a level to pick. */
export const ARGUMENTS_EFFORT = 'arguments'

export const isUltracodeEffort = (value: string | undefined): boolean =>
  value === ULTRACODE_EFFORT || value?.startsWith(ULTRACODE_LEVEL_PREFIX) === true

/** An effort value as its level (undefined when none was chosen) and whether Ultracode is on. */
export function splitEffort(value: string | undefined): {
  level: string | undefined
  ultracode: boolean
} {
  if (!value || !isUltracodeEffort(value)) {
    return { level: value || undefined, ultracode: false }
  }
  const level =
    value === ULTRACODE_EFFORT ? ULTRACODE_OWN_LEVEL : value.slice(ULTRACODE_LEVEL_PREFIX.length)
  return { level: level && level !== AGENT_DEFAULT_EFFORT ? level : undefined, ultracode: true }
}

/** The value storing `level` with Ultracode on or off; a Default stop counts as no level when on. */
export function joinEffort(level: string | undefined, ultracode: boolean): string | undefined {
  if (!ultracode) {
    return level
  }
  if (!level || level === AGENT_DEFAULT_EFFORT || level === TEXT_ACTION_DEFAULT_MODEL) {
    return ULTRACODE_DEFAULT_EFFORT
  }
  return level === ULTRACODE_OWN_LEVEL ? ULTRACODE_EFFORT : `${ULTRACODE_LEVEL_PREFIX}${level}`
}

/** The agent's own default level: no effort chosen means this stop. */
export const isDefaultEffortLevel = (choice: SessionOptionSelectChoice): boolean =>
  choice.value === TEXT_ACTION_DEFAULT_MODEL || choice.value.toLowerCase() === 'default'

export type EffortSliderLevels = {
  /** Weakest first, with the agent's own default leading; never an Ultracode value. */
  stops: SessionOptionSelectChoice[]
  /** Offered when the model has Ultracode; a toggle beside the stops. */
  ultracode: SessionOptionSelectChoice | undefined
  /** Ultracode runs at the chosen level. Without this it always runs at Extra high. */
  ultracodeKeepsLevel: boolean
}

export function effortSliderLevels(
  choices: readonly SessionOptionSelectChoice[]
): EffortSliderLevels {
  const ordered = orderEffortLevels(
    choices.filter(
      (choice) => !isUltracodeEffort(choice.value) && choice.value !== ARGUMENTS_EFFORT
    )
  )
  const ultracode = choices.find((choice) => choice.value === ULTRACODE_EFFORT)
  return {
    stops: [
      ...ordered.filter(isDefaultEffortLevel),
      ...ordered.filter((choice) => !isDefaultEffortLevel(choice))
    ],
    ultracode,
    ultracodeKeepsLevel:
      ultracode !== undefined && choices.some((choice) => choice.value === ULTRACODE_DEFAULT_EFFORT)
  }
}

/** The effort chosen for this chat or launch; undefined while the level shown is the agent's own. */
export function chosenEffort(
  descriptor: Pick<SessionOptionDescriptor, 'kind' | 'valueSource'>
): string | undefined {
  return descriptor.kind.type === 'select' && descriptor.valueSource !== 'default'
    ? descriptor.kind.currentValue
    : undefined
}

/** The level to show; `inherited` is the one the agent runs at when `current` names none. */
export function displayedEffortLevel(
  stops: readonly SessionOptionSelectChoice[],
  current: string | undefined,
  inherited?: string
): string | undefined {
  return splitEffort(current).level ?? stops.find(isDefaultEffortLevel)?.value ?? inherited
}

/** The level Ultracode returns to when turned off: the last one picked, else the one it runs at.
 *  Only for hosts where Ultracode replaces the level. */
export function effortLevelUnderUltracode(
  stops: readonly SessionOptionSelectChoice[],
  remembered: string | undefined
): string | undefined {
  const has = (value: string | undefined): value is string =>
    value !== undefined && stops.some((stop) => stop.value === value)
  if (has(remembered)) {
    return remembered
  }
  return has(ULTRACODE_OWN_LEVEL) ? ULTRACODE_OWN_LEVEL : stops[0]?.value
}

/** The effort to write when Ultracode is switched on or off. `chosen` is `chosenEffort`, so a level only
 *  inherited is never written as a pick. `remembered` is the last level before it, used only where
 *  Ultracode replaces the level. */
export function effortWithUltracode(
  levels: Pick<EffortSliderLevels, 'stops' | 'ultracodeKeepsLevel'>,
  chosen: string | undefined,
  on: boolean,
  remembered?: string
): string | undefined {
  if (!levels.ultracodeKeepsLevel) {
    return on ? ULTRACODE_EFFORT : effortLevelUnderUltracode(levels.stops, remembered)
  }
  // Unset returns to the Default stop where one is offered.
  return joinEffort(displayedEffortLevel(levels.stops, chosen), on) ?? AGENT_DEFAULT_EFFORT
}

/** Whether writing `next` only switches Ultracode, at the level `shown` already shows. */
export function switchesOnlyUltracode(
  shown: SessionOptionDescriptor | undefined,
  next: string
): boolean {
  const kind = shown?.kind
  if (kind?.type !== 'select' || !effortSliderLevels(kind.choices).ultracodeKeepsLevel) {
    return false
  }
  const before = splitEffort(kind.currentValue)
  const after = splitEffort(next)
  return (
    before.ultracode !== after.ultracode &&
    after.level !== undefined &&
    after.level === (before.level ?? kind.inheritedValue)
  )
}

/** `effort` as a model takes it: itself where offered. An Ultracode value it lacks becomes plain
 *  Ultracode, which older hosts know, else the level picked with it; undefined when neither is offered. */
export function offeredEffort(
  effort: string,
  offers: (value: string) => boolean
): string | undefined {
  const { level, ultracode } = splitEffort(effort)
  return [effort, ...(ultracode ? [ULTRACODE_EFFORT, level] : [])].find(
    (value) => value !== undefined && offers(value)
  )
}

/** The effort to write when `level` is picked: Ultracode stays on where it runs at any level. */
export function effortWithLevel(
  levels: Pick<EffortSliderLevels, 'ultracodeKeepsLevel'>,
  current: string | undefined,
  level: string
): string {
  return (levels.ultracodeKeepsLevel && joinEffort(level, isUltracodeEffort(current))) || level
}
