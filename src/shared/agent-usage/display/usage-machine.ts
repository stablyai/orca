import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'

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
