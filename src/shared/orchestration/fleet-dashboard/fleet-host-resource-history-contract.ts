import { effectiveMaxWorkers, type RegisteredHost } from '../hosts/host-registry-contract'
import type { HostResources } from '../hosts/host-resources-contract'

/** Advertised with the Fleet page: orchestration.fleetHostResourceHistory answers a host's last hour. */
export const FLEET_HOST_RESOURCE_HISTORY_RUNTIME_CAPABILITY =
  'orchestration.fleet-host-resource-history.v1'

export const FLEET_HOST_SAMPLE_EVERY_MS = 30_000

/** One hour of samples, kept in memory only. */
export const FLEET_HOST_SAMPLES_KEPT = 120

/** One host's capacity as the coordinator read it; null where the host did not say. */
export type FleetHostResourceSample = {
  at: string
  cpuCount: number | null
  load1: number | null
  ramTotalMib: number | null
  ramAvailableMib: number | null
  diskFreeMib: number | null
  diskTotalMib: number | null
  workers: number
  /** null: no cap. */
  maxWorkers: number | null
}

/** A sample's capacity without its read time: what the host bars draw. */
export type HostResourceLevels = Omit<FleetHostResourceSample, 'at'> & {
  /** Cores of the hosts whose load is summed, when fewer than `cpuCount` report one. */
  loadCpuCount?: number
}

/** Oldest first. */
export type FleetHostResourceHistory = { everyMs: number; samples: FleetHostResourceSample[] }

export type SampledFleetHost = Pick<
  RegisteredHost,
  'environmentId' | 'facts' | 'load' | 'maxWorkers' | 'hostClass'
>

/** A resources reading as bar levels, for a host outside a fleet snapshot too. */
export function hostResourceLevels(
  resources: HostResources | null,
  workers = 0,
  maxWorkers: number | null = null
): HostResourceLevels {
  return {
    cpuCount: resources?.cpuCount ?? null,
    load1: resources?.load1 ?? null,
    ramTotalMib: resources?.ramTotalMib ?? null,
    ramAvailableMib: resources?.ramAvailableMib ?? null,
    diskFreeMib: resources?.diskFreeMib ?? null,
    diskTotalMib: resources?.diskTotalMib ?? null,
    workers,
    maxWorkers
  }
}

/** A host's capacity now, as its last facts and this coordinator's worker count give it. */
export function fleetHostResourceSample(
  host: SampledFleetHost,
  at: string
): FleetHostResourceSample {
  // A row from another build may leave these out: no load is none, no cap setting is Auto.
  return {
    at,
    ...hostResourceLevels(
      host.facts?.resources ?? null,
      host.load ?? 0,
      effectiveMaxWorkers({ ...host, maxWorkers: host.maxWorkers ?? null })
    )
  }
}
