import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import { normalizeDisabledTuiAgents } from '../agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../settings/global-settings-types'
import { isWorkspaceBoardAvailable } from '../settings/workspace-board-availability'
import { agentTabActionId } from './definitions'
import type { KeybindingActionId, KeybindingOverrides } from './types'

const NO_UNAVAILABLE_ACTIONS: readonly KeybindingActionId[] = []
const AGENT_DASHBOARD_OFF: readonly KeybindingActionId[] = ['dashboard.toggle']
const WORKSPACE_BOARD_OFF: readonly KeybindingActionId[] = ['workspace.openBoard']
const BOTH_OFF: readonly KeybindingActionId[] = ['dashboard.toggle', 'workspace.openBoard']

// Why: store selectors compare by reference, so unchanged gates must reuse one array.
const unavailableActionIdsCache = new Map<string, readonly KeybindingActionId[]>()

type FeatureGateSettings = Pick<
  GlobalSettings,
  'experimentalAgentDashboardPopout' | 'workspaceBoardAvailable'
>

/** Actions whose feature is switched off: their saved chords stay stored but must not claim keys. */
export function getUnavailableKeybindingActionIds(
  settings:
    | (FeatureGateSettings & {
        disabledTuiAgents?: readonly TuiAgent[]
      })
    | null
    | undefined
): readonly KeybindingActionId[] {
  return getUnavailableKeybindingActionIdsForAgents(settings, settings?.disabledTuiAgents)
}

/** Desktop feature gates plus the disabled agents of the computer the active workspace runs on. */
export function getUnavailableKeybindingActionIdsForAgents(
  settings: FeatureGateSettings | null | undefined,
  disabledTuiAgents: readonly TuiAgent[] | null | undefined
): readonly KeybindingActionId[] {
  const dashboardOff = settings?.experimentalAgentDashboardPopout !== true
  // A new profile has no Workspace board, so a chord synced or restored from elsewhere falls through.
  const boardOff = !isWorkspaceBoardAvailable(settings)
  const base = dashboardOff
    ? boardOff
      ? BOTH_OFF
      : AGENT_DASHBOARD_OFF
    : boardOff
      ? WORKSPACE_BOARD_OFF
      : NO_UNAVAILABLE_ACTIONS
  // Disabled agents hide their Settings row and never launch, so their saved chords must not claim keys either.
  const disabledAgents = normalizeDisabledTuiAgents(disabledTuiAgents)
  if (disabledAgents.length === 0) {
    return base
  }
  const cacheKey = `${base.join(',')}\u0000${disabledAgents.join(',')}`
  const cached = unavailableActionIdsCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const unavailable: readonly KeybindingActionId[] = [
    ...base,
    ...disabledAgents.map((agent) => agentTabActionId(agent))
  ]
  unavailableActionIdsCache.set(cacheKey, unavailable)
  return unavailable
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
