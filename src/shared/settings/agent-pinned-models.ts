import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const MAX_PINNED_MODELS = 50

/** Model ids pinned per catalog agent, in the order pickers list them. */
export type AgentPinnedModels = Record<string, string[]>

export const AgentPinnedModelsSchema = lazyZodSchema(() =>
  z.record(z.string().min(1).max(64), z.array(z.string().min(1).max(512)).max(MAX_PINNED_MODELS))
)

/**
 * One step up or down. Up pins an unpinned model last; down on the last pin unpins it. Pins the
 * agent no longer lists keep their place and are stepped over. Returns `pins` when nothing moves.
 */
export function stepPinnedModel(
  pins: readonly string[],
  listed: ReadonlySet<string>,
  id: string,
  step: -1 | 1
): readonly string[] {
  const at = pins.indexOf(id)
  if (at === -1) {
    return step === -1 && pins.length < MAX_PINNED_MODELS ? [...pins, id] : pins
  }
  let to = at + step
  while (to >= 0 && to < pins.length && !listed.has(pins[to])) {
    to += step
  }
  if (to < 0) {
    return pins
  }
  const rest = pins.filter((pin) => pin !== id)
  return to >= pins.length ? rest : [...rest.slice(0, to), id, ...rest.slice(to)]
}
