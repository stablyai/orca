// A pull request's CI and conflict state a wait already heard when it was made, so a re-made wait
// doesn't wake on what woke the one before it. Orca Cloud tells a newly made wait the pull request's
// current state again, under the key the earlier wait got it with.
import type { Automation } from './automations/automation-definition'
import type { AutomationRun } from './automations/history/automation-run'
import type { AutomationRunEvent } from './automation-event-triggers'
import { PR_STATE_EVENT_KINDS } from './automation-github-triggers'

const HEARD_KINDS: readonly string[] = [...PR_STATE_EVENT_KINDS, 'ci_failed']

function isPrState(event: Pick<AutomationRunEvent, 'source' | 'event'>): boolean {
  return event.source === 'github' && HEARD_KINDS.includes(event.event)
}

/** The keys of the CI and conflict events the bot's other waits on the same pull request started a
 *  run on; a refused or missed one never woke the bot, so it isn't heard. */
export function heardPrState(
  wait: Pick<Automation, 'bot' | 'on' | 'once'>,
  automations: readonly Pick<Automation, 'id' | 'bot' | 'once'>[],
  runs: readonly Pick<AutomationRun, 'automationId' | 'event' | 'status'>[]
): string[] {
  const botId = wait.bot?.botId
  const subjects = new Set(
    (wait.on ?? []).flatMap((rule) =>
      isPrState(rule) && 'subject' in rule && rule.subject ? [rule.subject.toLowerCase()] : []
    )
  )
  if (!wait.once || !botId || subjects.size === 0) {
    return []
  }
  const waits = new Set(
    automations.filter((entry) => entry.once && entry.bot?.botId === botId).map(({ id }) => id)
  )
  return runs.flatMap(({ automationId, event, status }) =>
    waits.has(automationId) &&
    !status.startsWith('skipped_') &&
    event &&
    isPrState(event) &&
    subjects.has(event.subject?.toLowerCase() ?? '')
      ? [event.key]
      : []
  )
}

/** The event is pull request state the wait had already heard when it was made. */
export function alreadyHeard(
  automation: Pick<Automation, 'once'>,
  event: Pick<AutomationRunEvent, 'source' | 'event' | 'key'>
): boolean {
  return isPrState(event) && (automation.once?.heard?.includes(event.key) ?? false)
}
