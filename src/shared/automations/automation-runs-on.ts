import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { HostSelectorError, parseHostSelector } from '../orchestration/hosts/host-selector'
import { COORDINATOR_HOST_ID, type HostClass } from '../orchestration/hosts/host-registry-contract'

/** A run whose worker was lost is placed again at most this many times. */
export const AUTOMATION_RUNS_ON_MAX_RETRIES = 3

/** Where a bot's or an automation's runs go while the worker fleet is on; absent runs here. */
export type AutomationRunsOn = {
  /** As `worker-start --on` takes it: a host's name, `class=server`, `pool=<name>` or `any`. */
  on: string
  /** How many times a run whose worker was lost is placed again; absent is never. */
  retries?: number
}

function isSelector(on: string): boolean {
  try {
    parseHostSelector(on)
    return true
  } catch (error) {
    if (error instanceof HostSelectorError) {
      return false
    }
    throw error
  }
}

export const AutomationRunsOnSchema = lazyZodSchema(() =>
  z.object({
    on: z
      .string()
      .min(1)
      .max(256)
      .refine((on) => on === on.trim() && isSelector(on), 'Not a host name or host selector'),
    retries: z.number().int().min(0).max(AUTOMATION_RUNS_ON_MAX_RETRIES).optional()
  })
)

/** The stored choice, or null when it runs on this computer (absent, or `local`). */
export function runsOnFleet(runsOn: AutomationRunsOn | null | undefined): AutomationRunsOn | null {
  return runsOn && runsOn.on !== COORDINATOR_HOST_ID ? runsOn : null
}

/**
 * Where a run goes: the automation's own choice, else its bot's. A bot run that continues a chat
 * stays here, with that chat.
 */
export function effectiveRunsOn(
  automation: {
    runsOn?: AutomationRunsOn | null
    bot?: { runsIn: 'new' | 'chat' } | null
  },
  bot?: { runsOn?: AutomationRunsOn | null } | null
): AutomationRunsOn | null {
  if (automation.bot?.runsIn === 'chat') {
    return null
  }
  return runsOnFleet(automation.runsOn) ?? (automation.bot ? runsOnFleet(bot?.runsOn) : null)
}

export type RunsOnChoiceKind = 'here' | 'host' | 'servers' | 'pool' | 'any'

/** One "Runs on" option; `on` is what is saved (null: this computer). `missing`: a saved host or pool
 *  the fleet no longer has, so runs can't be placed there. */
export type RunsOnChoice = {
  kind: RunsOnChoiceKind
  on: string | null
  name?: string
  missing?: true
}

type ChoiceHost = {
  environmentId: string
  name: string
  hostClass: HostClass
  labels: Readonly<Record<string, string>>
  trust?: string
}

/**
 * This computer, each fleet host by name, any VM, each pool, and any host, in that order. A pool's
 * pods come and go, so the pool is offered, not its pods; a host at trust none takes no named work.
 */
export function runsOnChoices(hosts: readonly ChoiceHost[]): RunsOnChoice[] {
  const fleet = hosts.filter((host) => host.environmentId !== COORDINATOR_HOST_ID)
  const named = fleet
    .filter((host) => !host.labels.pool && host.trust !== 'none')
    .map((host) => host.name)
    .filter((name, index, all) => name && all.indexOf(name) === index)
    .sort((a, b) => a.localeCompare(b))
  const pools = [...new Set(fleet.map((host) => host.labels.pool).filter(Boolean))].sort()
  return [
    { kind: 'here', on: null },
    ...named.map((name): RunsOnChoice => ({ kind: 'host', on: name, name })),
    ...(fleet.some((host) => host.hostClass === 'server')
      ? [{ kind: 'servers', on: 'class=server' } as const]
      : []),
    ...pools.map((pool): RunsOnChoice => ({ kind: 'pool', on: `pool=${pool}`, name: pool })),
    { kind: 'any', on: 'any' }
  ]
}

/** The choice a saved value reads as; a value no host offers now is kept as its own choice. */
export function runsOnChoiceOf(
  choices: readonly RunsOnChoice[],
  runsOn: AutomationRunsOn | null | undefined
): RunsOnChoice {
  const on = runsOnFleet(runsOn)?.on ?? null
  const found = choices.find((choice) => choice.on === on)
  if (found) {
    return found
  }
  if (on === null) {
    return { kind: 'here', on: null }
  }
  if (on === 'class=server') {
    return { kind: 'servers', on }
  }
  if (on.startsWith('pool=') && !on.includes(',')) {
    return { kind: 'pool', on, name: on.slice('pool='.length), missing: true }
  }
  return { kind: 'host', on, name: on, missing: true }
}

/** Where a fleet run ran, kept on the run so its owner's history says so. */
export type AutomationRunPlacement = {
  /** The host's name as the fleet lists it. */
  host: string
  environmentId: string
  /** What the run asked for (`class=server`, ...), so a re-placement asks the same. */
  on: string
  taskId: string
  dispatchId: string
  /** 1 for the first placement, 2 after one lost worker, ... */
  attempt: number
  /** The placement's reasons, as `worker-start --on` explains them. */
  why?: string
  /** Hosts an earlier attempt of this run was lost on, oldest first. */
  lostOn?: readonly string[]
}
