// A Slack, GitHub or Linear rule's filters: their caps, and the names saved beside them.
import type { AutomationConnectorEventTrigger } from './automation-event-triggers'
import { sliceAtGraphemeCodeUnitLimit } from './text/surrogate-safe-text-slice'

// The cloud's caps on a rule; it drops a rule over them, which would then never fire.
const MAX_TRIGGER_PLACES = 10
const MAX_TRIGGER_ID_LENGTH = 128
const MAX_TRIGGER_FILTER_LENGTH = 200

/** Everyone the rule's `from` and `exceptFrom` name. */
export function rulePeople(rule: Pick<AutomationConnectorEventTrigger, 'from' | 'exceptFrom'>) {
  return [...(rule.from ?? []), ...(rule.exceptFrom ?? [])]
}

/**
 * The rule with `names` cut to its own in, project, subject and people values, each within the
 * cloud's display cap; absent when none is named. Saved automations from before names have none.
 */
export function withTriggerNames(
  rule: AutomationConnectorEventTrigger,
  names: Readonly<Record<string, string | undefined>>
): AutomationConnectorEventTrigger {
  const values = [
    ...(rule.in ?? []),
    ...(rule.project ?? []),
    ...(rule.subject ? [rule.subject] : []),
    ...rulePeople(rule)
  ]
  const kept = Object.fromEntries(
    values.flatMap((value) => {
      const name = names[value]?.trim()
      return name ? [[value, sliceAtGraphemeCodeUnitLimit(name, MAX_TRIGGER_FILTER_LENGTH)]] : []
    })
  )
  const named: AutomationConnectorEventTrigger = { ...rule, names: kept }
  if (Object.keys(kept).length === 0) {
    delete named.names
  }
  return named
}

/** Refuses filters the cloud would drop (over its caps) or never match (project= off Linear). */
export function assertTriggerFilters(trigger: AutomationConnectorEventTrigger): void {
  const lists = [trigger.in, trigger.project, trigger.from, trigger.exceptFrom]
  if (lists.some((list) => (list?.length ?? 0) > MAX_TRIGGER_PLACES)) {
    throw new Error(
      `The ${trigger.source}.${trigger.event} trigger's filters take at most ${MAX_TRIGGER_PLACES} values each.`
    )
  }
  if (
    [trigger.id, ...lists.flatMap((list) => list ?? [])].some(
      (id) => id.length > MAX_TRIGGER_ID_LENGTH
    ) ||
    [trigger.textContains, trigger.subject, trigger.label].some(
      (text) => (text?.length ?? 0) > MAX_TRIGGER_FILTER_LENGTH
    )
  ) {
    throw new Error(`The ${trigger.source}.${trigger.event} trigger's filters are too long.`)
  }
  if (trigger.project && trigger.source !== 'linear') {
    throw new Error(`project= is for Linear events only, not ${trigger.source}.${trigger.event}.`)
  }
}
