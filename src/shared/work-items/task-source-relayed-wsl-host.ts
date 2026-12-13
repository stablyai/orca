import { parseExecutionHostId } from '../execution-host/execution-host'
import {
  parseRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '../remote-runtime/relay/relayed-wsl-host-id'
import type { TaskSourceContext } from './task-source-context'

/** The relayed WSL host a task source runs on: its integrations are connected there, not here. */
export function taskSourceRelayedWslHost(
  context: Pick<TaskSourceContext, 'hostId'> | null | undefined
): RelayedWslHostTarget | null {
  const host = parseExecutionHostId(context?.hostId)
  return host?.kind === 'runtime' ? parseRelayedWslHostEnvironmentId(host.environmentId) : null
}
