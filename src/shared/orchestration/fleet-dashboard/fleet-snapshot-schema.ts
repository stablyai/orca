import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { FleetSnapshot } from './fleet-dashboard-contract'

const Section = lazyZodSchema(() =>
  z.object({ items: z.array(z.unknown()), error: z.string().optional() })
)

const Snapshot = lazyZodSchema(() =>
  z.object({
    at: z.string(),
    coordinator: z.object({ mode: z.string() }).passthrough(),
    hosts: Section,
    pools: Section,
    projects: Section,
    events: Section
  })
)

// Coordinators on other builds leave optional parts out; a row missing its id is dropped.
const HostRow = lazyZodSchema(() =>
  z
    .object({
      environmentId: z.string(),
      name: z.string().optional(),
      hostClass: z.string().default('server'),
      accepts: z.array(z.string()).default([]),
      trust: z.string().default('none'),
      labels: z.record(z.string(), z.string()).default({}),
      maxWorkers: z.number().nullable().default(null),
      facts: z.object({}).passthrough().nullable().default(null),
      leaseState: z.string().nullable().default(null),
      load: z.number().default(0),
      identityChangedAt: z.string().nullable().default(null),
      lease: z.object({}).passthrough().nullable().default(null),
      workers: z.array(z.object({ dispatchId: z.string() }).passthrough()).default([]),
      jobs: z.array(z.object({ jobId: z.string() }).passthrough()).default([]),
      drain: z.object({}).passthrough().nullable().default(null)
    })
    .passthrough()
    .transform((row) => ({ ...row, name: row.name ?? row.environmentId }))
)

const PoolRow = lazyZodSchema(() =>
  z
    .object({
      pool: z
        .object({
          name: z.string(),
          maxMembers: z.number().default(0),
          memberMaxWorkers: z.number().nullable().default(null),
          accepts: z.array(z.string()).default([]),
          labels: z.record(z.string(), z.string()).default({})
        })
        .passthrough(),
      members: z.array(z.object({ instanceId: z.string() }).passthrough()).default([]),
      waiting: z.array(z.string()).default([]),
      headroomAt: z.string().nullable().default(null)
    })
    .passthrough()
)

function readableRows(items: unknown[], row: z.ZodType): unknown[] {
  return items.flatMap((item) => {
    const parsed = row.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

/** A fleetSnapshot answer with host and pool rows filled to the contract, or null when unreadable. */
export function parseFleetSnapshot(value: unknown): FleetSnapshot | null {
  const parsed = Snapshot.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const snapshot = {
    ...parsed.data,
    hosts: { ...parsed.data.hosts, items: readableRows(parsed.data.hosts.items, HostRow) },
    pools: { ...parsed.data.pools, items: readableRows(parsed.data.pools.items, PoolRow) }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sections checked above; host and pool rows filled with defaults for every field the contract requires.
  return snapshot as unknown as FleetSnapshot
}
