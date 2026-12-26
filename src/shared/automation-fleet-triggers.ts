// Fleet automation rules: matched on the coordinator that runs the fleet, so they are never sent to
// Orca Cloud and an older cloud never sees them.

export const FLEET_EVENT_SOURCE = 'fleet'
/** The client reads fleet rules; an older one counts `fleet` as a missing connector. */
export const FLEET_TRIGGERS_RUNTIME_CAPABILITY = 'fleet.triggers.v1' as const

export const FLEET_TRIGGER_EVENTS = [
  'worker_finished',
  'worker_failed',
  'worker_stuck',
  'host_offline',
  'host_back',
  'pool_full',
  'pipeline_finished'
] as const
export type FleetTriggerEvent = (typeof FLEET_TRIGGER_EVENTS)[number]

const MAX_FILTER_LENGTH = 200
const MAX_NAMES = 20

/** The events a host= filter narrows: those that happen on one host. */
const HOST_EVENTS: readonly FleetTriggerEvent[] = [
  'worker_finished',
  'worker_failed',
  'worker_stuck',
  'host_offline',
  'host_back'
]
/** The events a pool= filter narrows: those on a pool's host, and a pool's own. */
const POOL_EVENTS: readonly FleetTriggerEvent[] = [...HOST_EVENTS, 'pool_full']

/** A fleet rule. `hosts` and `pools` are fleet names, matched in any case; absent means any. */
export type AutomationFleetTrigger = {
  id: string
  source: typeof FLEET_EVENT_SOURCE
  event: FleetTriggerEvent
  hosts?: string[]
  pools?: string[]
}

export function isFleetTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: typeof FLEET_EVENT_SOURCE }> {
  return trigger.source === FLEET_EVENT_SOURCE
}

export function fleetEventTakesHost(event: FleetTriggerEvent): boolean {
  return HOST_EVENTS.includes(event)
}

export function fleetEventTakesPool(event: FleetTriggerEvent): boolean {
  return POOL_EVENTS.includes(event)
}

export function assertFleetTrigger(trigger: AutomationFleetTrigger): void {
  const label = `fleet.${trigger.event}`
  for (const [names, allowed, key] of [
    [trigger.hosts, fleetEventTakesHost(trigger.event), 'host'],
    [trigger.pools, fleetEventTakesPool(trigger.event), 'pool']
  ] as const) {
    if (names === undefined) {
      continue
    }
    if (!allowed) {
      throw new Error(`${label} takes no ${key}= filter.`)
    }
    if (
      names.length === 0 ||
      names.length > MAX_NAMES ||
      names.some((name) => !name.trim() || name.length > MAX_FILTER_LENGTH)
    ) {
      throw new Error(`The ${label} trigger's ${key}= filter needs 1 to ${MAX_NAMES} names.`)
    }
  }
}

/** What happened in the fleet, as a rule is matched against it. */
export type FleetTriggerFact = {
  event: FleetTriggerEvent
  /** One run per key: the same happening seen twice starts one run. */
  key: string
  /** Later facts on it fold into its unfinished run (one worker, host or pool). */
  subject: string
  host: string | null
  pool: string | null
  /** The worker's Dispatch, so an automation is never started by its own fleet run. */
  dispatchId?: string
  /** Who started the worker, so an automation's own fleet runs never start automations. */
  creatorSessionId?: string
  occurredAt: number
  /** Names, states and reasons only; quoted to the run, never instructions. */
  text: string
}

function named(names: readonly string[] | undefined, value: string | null): boolean {
  if (!names) {
    return true
  }
  const key = value?.toLowerCase()
  return key !== undefined && names.some((name) => name.toLowerCase() === key)
}

export function fleetRuleMatches(rule: AutomationFleetTrigger, fact: FleetTriggerFact): boolean {
  return rule.event === fact.event && named(rule.hosts, fact.host) && named(rule.pools, fact.pool)
}
