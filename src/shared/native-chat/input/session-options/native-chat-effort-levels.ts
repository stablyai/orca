import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../native-chat-session-options'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../agent-launch/picker/agent-launch-picker-text-action'
import { orderEffortLevels } from '../../../agent-session/options/view/effort-level-order'

/** A workflow mode stored as an effort value; it is a toggle beside the levels, not a stop. */
export const ULTRACODE_EFFORT = 'ultracode'
/** The level Claude runs at where Ultracode is still an effort of its own. */
export const ULTRACODE_EFFORT_LEVEL = 'xhigh'

/** Effort set by a recipe's own Arguments: a state to show, never a level to pick. */
export const ARGUMENTS_EFFORT = 'arguments'

/** The agent's own default level: no effort chosen means this stop. */
export const isDefaultEffortLevel = (choice: SessionOptionSelectChoice): boolean =>
  choice.value === TEXT_ACTION_DEFAULT_MODEL || choice.value.toLowerCase() === 'default'

/** The slider's stops weakest first, with the agent's own default leading, and the Ultracode mode apart. */
export function effortSliderLevels(choices: readonly SessionOptionSelectChoice[]): {
  stops: SessionOptionSelectChoice[]
  ultracode: SessionOptionSelectChoice | undefined
} {
  const ordered = orderEffortLevels(
    choices.filter(
      (choice) => choice.value !== ULTRACODE_EFFORT && choice.value !== ARGUMENTS_EFFORT
    )
  )
  return {
    stops: [
      ...ordered.filter(isDefaultEffortLevel),
      ...ordered.filter((choice) => !isDefaultEffortLevel(choice))
    ],
    ultracode: choices.find((choice) => choice.value === ULTRACODE_EFFORT)
  }
}

export function displayedEffortLevel(
  stops: readonly SessionOptionSelectChoice[],
  current: string | undefined
): string | undefined {
  // Claude runs Ultracode at xhigh. The remembered level is only for switching back.
  return current === ULTRACODE_EFFORT
    ? ULTRACODE_EFFORT_LEVEL
    : (current ?? stops.find(isDefaultEffortLevel)?.value)
}

/** The level Ultracode returns to when turned off: the last one picked, else the one it runs at. */
export function effortLevelUnderUltracode(
  stops: readonly SessionOptionSelectChoice[],
  remembered: string | undefined
): string | undefined {
  const has = (value: string | undefined): value is string =>
    value !== undefined && stops.some((stop) => stop.value === value)
  if (has(remembered)) {
    return remembered
  }
  return has(ULTRACODE_EFFORT_LEVEL) ? ULTRACODE_EFFORT_LEVEL : stops[0]?.value
}

/** Moves effort one level; false when it cannot, so the key keeps its text meaning. */
export type StepEffort = (direction: 1 | -1) => boolean

/** The level one step up or down; null at either end, undefined when effort cannot be stepped. */
export function steppedEffortLevel(
  effort: SessionOptionDescriptor | undefined,
  direction: 1 | -1
): string | null | undefined {
  if (
    !effort?.settable ||
    effort.category !== 'thought_level' ||
    effort.action ||
    effort.kind.type !== 'select'
  ) {
    return undefined
  }
  const { stops } = effortSliderLevels(effort.kind.choices)
  const level = displayedEffortLevel(
    stops,
    effort.valueSource === 'unknown' ? undefined : effort.kind.currentValue
  )
  // Unset is the agent's own default, one step below the first level.
  const index = stops.findIndex((stop) => stop.value === level)
  if (stops.length < 2 || (index === -1 && level !== undefined)) {
    return undefined
  }
  return stops[index + direction]?.value ?? null
}
