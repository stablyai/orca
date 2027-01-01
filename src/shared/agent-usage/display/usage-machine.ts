import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'

/** The machine the usage popover is pinned to; null follows the focused workspace. */
export type UsageMachine = ExecutionHostId | null

/** Plain SSH hosts have no account services, so only this computer or an Orca server can be pinned. */
export function normalizeUsageMachine(value: unknown): UsageMachine {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseExecutionHostId(value)
  return parsed && parsed.kind !== 'ssh' ? parsed.id : null
}

export function isLocalUsageMachine(pickedMachine: UsageMachine, remoteOwned: boolean): boolean {
  return !remoteOwned && (pickedMachine === null || pickedMachine === LOCAL_EXECUTION_HOST_ID)
}

type UsageAreaSurface = 'menu' | 'empty' | 'none'

/** What the status bar's usage area shows. A saved pick keeps the menu: it holds the only way back.
 *  An open menu, or a machine still answering, keeps it too, so a switch never closes it. */
export function usageAreaSurface(args: {
  pickedMachine: UsageMachine
  empty: boolean
  hasMeters: boolean
  menuOpen?: boolean
  loading?: boolean
}): UsageAreaSurface {
  if (args.pickedMachine !== null || args.menuOpen || args.loading) {
    return 'menu'
  }
  if (args.empty) {
    return 'empty'
  }
  return args.hasMeters ? 'menu' : 'none'
}
