import type { AgentSessionModelOption } from './agent-session-model-option'

type ModelSizes = Pick<AgentSessionModelOption, 'contextWindows' | 'defaultContextWindow'>

/** A model's sizes from the newest row that looked. A chat on a picked size cannot name the model's
 *  own, so that comes from whichever row knows it. */
export function knownContextWindows(
  newer: ModelSizes | undefined,
  older: ModelSizes | undefined
): ModelSizes {
  const contextWindows = newer?.contextWindows ?? older?.contextWindows
  const own = newer?.defaultContextWindow ?? older?.defaultContextWindow
  return contextWindows
    ? {
        contextWindows,
        ...(contextWindows.some(({ value }) => value === own) ? { defaultContextWindow: own } : {})
      }
    : {}
}
