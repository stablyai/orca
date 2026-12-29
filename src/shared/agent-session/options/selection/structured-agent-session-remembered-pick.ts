import { switchesOnlyUltracode } from '../../../native-chat/input/session-options/native-chat-effort-levels'
import {
  structuredAgentSessionOptionPicks,
  type StructuredAgentSessionOptionState,
  type StructuredSessionOptionPick
} from '../structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../view/structured-agent-session-option-view'

/** How one picker write is remembered, judged against what `view` showed when it was made. */
export function structuredAgentSessionRememberedPick(
  view: StructuredAgentSessionOptionState,
  id: string,
  encoded: string,
  existingChat: boolean
): StructuredSessionOptionPick | undefined {
  const pick = structuredAgentSessionOptionPicks(view, { [id]: encoded }, existingChat)[0]
  if (!pick || id !== 'effort') {
    return pick
  }
  const shown = structuredAgentSessionShownSnapshot(view).find((row) => row.id === 'effort')
  return switchesOnlyUltracode(shown, encoded) ? { ...pick, ultracodeOnly: true } : pick
}
