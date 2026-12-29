import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import { hiddenKeybindingActionIds } from './hidden-actions'
import type { GlobalSettings } from '../settings/global-settings-types'
import type { KeybindingActionId, KeybindingOverrides } from './types'
import { isWorkspaceBoardAvailable } from '../settings/workspace-board-availability'

const NO_UNAVAILABLE_ACTIONS: readonly KeybindingActionId[] = []
const AGENT_DASHBOARD_OFF: readonly KeybindingActionId[] = ['dashboard.toggle']
const WORKSPACE_BOARD_OFF: readonly KeybindingActionId[] = ['workspace.openBoard']
const BOTH_OFF: readonly KeybindingActionId[] = ['dashboard.toggle', 'workspace.openBoard']

/** Actions whose feature is switched off: their saved chords stay stored but must not claim keys. */
export function getUnavailableKeybindingActionIds(
  settings:
    | Pick<GlobalSettings, 'experimentalAgentDashboardPopout' | 'workspaceBoardAvailable'>
    | null
    | undefined
): readonly KeybindingActionId[] {
  const dashboardOff = settings?.experimentalAgentDashboardPopout !== true
  // A new profile has no Workspace board, so a chord synced or restored from elsewhere falls through.
  const boardOff = !isWorkspaceBoardAvailable(settings)
  if (dashboardOff) {
    return boardOff ? BOTH_OFF : AGENT_DASHBOARD_OFF
  }
  return boardOff ? WORKSPACE_BOARD_OFF : NO_UNAVAILABLE_ACTIONS
}

/** The overrides that may claim keys: unavailable actions' saved chords unbound, the same map when none are saved. */
export function maskUnavailableKeybindingOverrides(
  overrides: KeybindingOverrides,
  unavailableActionIds: readonly KeybindingActionId[]
): KeybindingOverrides {
  const masked = unavailableActionIds.filter((actionId) => (overrides[actionId]?.length ?? 0) > 0)
  if (masked.length === 0) {
    return overrides
  }
  const dispatchable = { ...overrides }
  for (const actionId of masked) {
    dispatchable[actionId] = []
  }
  return dispatchable
}

export type AgentShortcutContext = {
  worktreeId: string | null
  disabled: readonly TuiAgent[]
  floating: readonly TuiAgent[]
}

export function maskDisabledAgentOverrides(
  overrides: KeybindingOverrides,
  disabledTuiAgents?: readonly TuiAgent[]
): KeybindingOverrides {
  return disabledTuiAgents?.length
    ? maskUnavailableKeybindingOverrides(
        overrides,
        hiddenKeybindingActionIds({ disabledTuiAgents })
      )
    : overrides
}

/** The floating workspace always launches locally, even over a paired workspace. */
export function agentShortcutOverrides(
  overrides: KeybindingOverrides,
  context: AgentShortcutContext
) {
  const active = maskDisabledAgentOverrides(overrides, context.disabled)
  return {
    active,
    floating:
      context.disabled === context.floating
        ? active
        : maskDisabledAgentOverrides(overrides, context.floating)
  }
}
