import type { HostMachine } from '../../execution-host/host-machine-line'
import type { RuntimeStatus } from '../../remote-runtime/session-graph/runtime-session-contracts'
import type { HostComputerUse } from '../../orchestration/hosts/host-fleet-role-contract'
import type { HostResources } from '../../orchestration/hosts/host-resources-contract'

/** Every field added since v1.3.51 is optional: servers we refuse as too old answer this too. */
export type HostStatusReply = RuntimeStatus & {
  hostMachine?: HostMachine
  /** Only for a person's desktop, on a host that updates agent CLIs by itself. */
  agentCliReceiptToken?: string
  /** What placement may give new work here; absent when the read failed or on older hosts. */
  hostResources?: HostResources
  /** What this host offers for computer use; only while the worker fleet is on. */
  hostComputerUse?: HostComputerUse
}

/** A paired socket stamps `deviceScope`; hosts from v1.4.246 to v1.4.280 leave out `graphStatus`. */
type HostLiveness = Pick<RuntimeStatus, 'runtimeId' | 'deviceScope'> &
  Partial<Pick<RuntimeStatus, 'graphStatus' | 'hostIncarnation'>>

/** Answers only `probe: true`; a host that predates probes sends its whole status. */
export type HostLivenessReply = HostLiveness &
  Partial<Record<Exclude<keyof HostStatusReply, keyof HostLiveness>, undefined>>

type HostResourcesField = 'runtimeId' | 'machineName' | 'hostResources'

/** Answers only `resources: true`; a host that predates it sends its whole status. */
export type HostResourcesReply = Pick<HostStatusReply, HostResourcesField> &
  Partial<Record<Exclude<keyof HostStatusReply, HostResourcesField>, undefined>>

export type StatusRpcResults = {
  'status.get': HostStatusReply | HostLivenessReply | HostResourcesReply
}
