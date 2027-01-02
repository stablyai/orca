import type { AutomationMetadata } from '../../automations/automation-metadata'
import type { Automation } from '../../automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../automations/history/automation-run'
import type { AutomationListResult } from '../../automations/ownership/automation-list-scope'
import type { AutomationOwnerPrecondition } from '../../automations/ownership/automation-owner-precondition'

type TriggerOmissions = {
  /** By automation ID, and only to the command line. Older hosts omit this. */
  omittedTriggerIds?: Record<string, string[]>
}

type AutomationSaved = TriggerOmissions & {
  automation: Automation
  /** By automation ID: why a chat app may hide the messages a rule waits for. Older hosts omit this. */
  hearingNotes?: Record<string, string>
}

type PausedBotAutomations = {
  /** Automations that are on but whose bot is paused, only to the command line. Older hosts omit this. */
  pausedBotAutomationIds?: string[]
}

/** Hosts before v1.4.191 send only `automations`. */
type AutomationListed = TriggerOmissions &
  PausedBotAutomations & { firedWaits?: string[] } & (
    | AutomationListResult
    | { automations: Automation[]; items?: undefined }
  )

type AutomationRunList = { runs: readonly ReadonlyAutomationRun[]; run?: undefined }

export type AutomationRpcResults = {
  'automation.cancelRun': { run: ReadonlyAutomationRun }
  'automation.create': AutomationSaved
  'automation.delete': { removed: boolean; id: string }
  'automation.list': AutomationListed
  'automation.listMetadata': { automations: AutomationMetadata[] }
  'automation.showMetadata': { automation: AutomationMetadata }
  'automation.rerun': { run: ReadonlyAutomationRun }
  'automation.runNow': { run: ReadonlyAutomationRun }
  /** One run for a `runId`, else a list: hosts before v1.4.252 ignore `runId`, before v1.4.197 paging. */
  'automation.runs':
    | { run: ReadonlyAutomationRun; runs?: undefined }
    | AutomationRunList
    | (AutomationRunList & { nextCursor: string | null })
  /** An older host sends no `owner`; so does this one when it cannot tell. */
  'automation.show': TriggerOmissions &
    PausedBotAutomations & {
      automation: Automation
      owner?: AutomationOwnerPrecondition
    }
  'automation.update': AutomationSaved
}
