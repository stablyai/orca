import type { HostMachine } from '../../execution-host/host-machine-line'
import type { RuntimeStatus } from '../../remote-runtime/session-graph/runtime-session-contracts'

/** Every field added since v1.3.51 is optional: the oldest accepted hosts answer this too. */
export type HostStatusReply = RuntimeStatus & {
  hostMachine?: HostMachine
  /** Only for a person's desktop, on a host that updates agent CLIs by itself. */
  agentCliReceiptToken?: string
}

/** A paired socket stamps `deviceScope` on a probe's answer too. */
type HostLiveness = Pick<RuntimeStatus, 'runtimeId' | 'graphStatus' | 'deviceScope'>

/** Answers only `probe: true`; a host that predates probes sends its whole status. */
export type HostLivenessReply = HostLiveness &
  Partial<Record<Exclude<keyof HostStatusReply, keyof HostLiveness>, undefined>>

export type StatusRpcResults = {
  'status.get': HostStatusReply | HostLivenessReply
}
