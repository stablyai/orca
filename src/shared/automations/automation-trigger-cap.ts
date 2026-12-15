// Which bot automations' event rules the connector hello drops, so a create can warn and a list can mark them.
import { CONNECTOR_CLIENT_LIMITS } from '../connectors/connector-client-limits'
import { isGoogleTrigger } from '../automation-google-triggers'
import type { Automation } from './automation-definition'

type RuleCarrier = Pick<Automation, 'name' | 'enabled' | 'bot' | 'on'>

/**
 * The one collation for cap accounting, used by both the hello producer (`listAutomations`) and
 * this helper. The hello's charge order must match here whatever locale each process defaults to:
 * a CLI whose default collation differs from the runtime's would otherwise re-sort an `ä`-heavy
 * name group across a `z` name and annotate the wrong automation (CodeRabbit probe, #70213).
 */
export const AUTOMATION_CAP_NAME_COLLATION = 'en'

/** A bot automation's rules the hello carries, in the hello's accounting (Google rules never go). */
function helloRules(automation: RuleCarrier) {
  return automation.bot ? (automation.on ?? []).filter((trigger) => !isGoogleTrigger(trigger)) : []
}

/**
 * The automations whose event rules fall past the hello's `maxHelloTriggers` cap, so those rules
 * never match anything. The hello reads `listAutomations`, which sorts by name, so late names lose
 * their rules first; identity, not name, keys the result (names may repeat). A disabled automation
 * lists no rules hello-side, so it spends none of the cap; the hello's byte budget can only drop
 * more rules than this says.
 */
export function automationsPastTriggerCap<T extends RuleCarrier>(
  automations: readonly T[]
): Set<T> {
  const sorted = [...automations].sort((left, right) =>
    left.name.localeCompare(right.name, AUTOMATION_CAP_NAME_COLLATION)
  )
  let budget = CONNECTOR_CLIENT_LIMITS.maxHelloTriggers
  const past = new Set<T>()
  for (const automation of sorted) {
    if (!automation.enabled) {
      continue
    }
    const rules = helloRules(automation).length
    const counted = Math.min(rules, budget)
    budget -= counted
    if (counted < rules) {
      past.add(automation)
    }
  }
  return past
}

/**
 * The automations first pushed past the cap by `created` joining `automations`: an earlier-sorted
 * create fits itself yet can displace a late automation's rules (five full automations leave no
 * budget, so an `aaa`-named create silently pushed `zzz` past the cap, #70213), and only the
 * newly past ones are news a create should warn about.
 */
export function automationsPastTriggerCapAfterCreate<T extends RuleCarrier>(
  automations: readonly T[],
  created: T
): Set<T> {
  const before = automationsPastTriggerCap(
    automations.filter((automation) => automation !== created)
  )
  const after = automationsPastTriggerCap(automations)
  return new Set([...after].filter((automation) => !before.has(automation)))
}
