// Orchestration automation rules: matched on the host that runs the workers, so they are never sent
// to Orca Cloud and an older cloud never sees them.

// The same caps as a connector rule's filters.
const MAX_FILTER_LENGTH = 200
const MAX_DISPATCHES = 10

/**
 * An orchestration rule, checked on this host only. `dispatch` names the Dispatches it listens on;
 * absent means every Dispatch whose worker settles here without delivering its outcome.
 */
export type AutomationOrchestrationTrigger = {
  id: string
  source: 'orchestration'
  event: 'worker_stopped'
  /** Dispatch ids ("ctx_…"); absent listens to every Dispatch on this host. */
  dispatch?: string[]
}

export function isOrchestrationTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: 'orchestration' }> {
  return trigger.source === 'orchestration'
}

export function assertOrchestrationTrigger(trigger: AutomationOrchestrationTrigger): void {
  if (
    (trigger.dispatch ?? []).some((id) => id.length > MAX_FILTER_LENGTH) ||
    (trigger.dispatch?.length ?? 0) > MAX_DISPATCHES
  ) {
    throw new Error(`The ${trigger.source}.${trigger.event} trigger's filters are too long.`)
  }
}

/** Clients from before orchestration rules count them as a missing connector; they get each automation without them. */
export const ORCHESTRATION_TRIGGERS_RUNTIME_CAPABILITY = 'orchestration.triggers.v1' as const
