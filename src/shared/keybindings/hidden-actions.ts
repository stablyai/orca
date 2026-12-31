import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import { normalizeDisabledTuiAgents } from '../agent-launch/catalog/tui-agent-selection'
import {
  isWorkspaceBoardAvailable,
  type WorkspaceBoardRolloutSettings
} from '../settings/workspace-board-availability'
import { agentTabActionId } from './definitions'
import type { KeybindingActionId } from './types'

/** Actions whose Settings row is hidden (disabled agent, board off): their stored chords must not block recording. */
export function hiddenKeybindingActionIds(
  settings:
    | ({ disabledTuiAgents?: readonly TuiAgent[] } & WorkspaceBoardRolloutSettings)
    | null
    | undefined
): KeybindingActionId[] {
  const hidden: KeybindingActionId[] = normalizeDisabledTuiAgents(settings?.disabledTuiAgents).map(
    (agent) => agentTabActionId(agent)
  )
  if (!isWorkspaceBoardAvailable(settings)) {
    hidden.push('workspace.openBoard')
  }
  return hidden
}
