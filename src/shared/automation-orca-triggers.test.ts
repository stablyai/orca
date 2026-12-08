import { describe, expect, it } from 'vitest'
import {
  assertAutomationEventTriggers,
  EVENT_ONLY_SCHEDULE,
  isConnectorSource,
  isConnectorTrigger,
  type AutomationEventTrigger
} from './automation-event-triggers'
import {
  assertOrcaTrigger,
  parseOrcaItemStatus,
  type AutomationOrcaTrigger
} from './automation-orca-triggers'
import type { Automation } from './automations/automation-definition'
import {
  botEventSources,
  botEventTriggerRefusal,
  cloudEventRules,
  unheardEventTriggers,
  wontFireNote
} from './bot-event-sources'
import { AutomationEventTriggers } from './rpc-contract/automation-bot-params'

function botAutomation(
  on: AutomationEventTrigger[],
  overrides: Partial<Automation> = {}
): Automation {
  const now = Date.parse('2026-12-07T12:00:00Z')
  return {
    id: 'auto-orca-1',
    name: 'Follow up',
    prompt: 'Run cleanup',
    precheck: null,
    agentId: 'claude',
    bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' },
    on,
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: EVENT_ONLY_SCHEDULE.rrule,
    dtstart: EVENT_ONLY_SCHEDULE.dtstart,
    enabled: true,
    nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 30,
    createdAt: now,
    updatedAt: now,
    ...overrides
  }
}

describe('local-first Orca lifecycle triggers', () => {
  it('are always heard locally without Orca Cloud sign-in or external connectors', () => {
    const signedOutBot = {
      name: 'Ranger',
      cloudSignedOut: true,
      signInServer: null
    }
    const rules: AutomationOrcaTrigger[] = [
      { id: 'on-1', source: 'orca', event: 'item_closed', item: 42 },
      {
        id: 'on-2',
        source: 'orca',
        event: 'item_status_changed',
        bot: 'Ranger',
        status: 'needs_you'
      },
      {
        id: 'on-3',
        source: 'orca',
        event: 'worker_settled',
        dispatch: 'ctx_abc',
        outcome: 'failed'
      }
    ]

    expect(isConnectorSource('orca')).toBe(false)
    expect(rules.every((rule) => !isConnectorTrigger(rule))).toBe(true)
    expect(botEventSources(signedOutBot)).toEqual(['orca'])
    expect(unheardEventTriggers(signedOutBot, rules)).toEqual([])
    expect(cloudEventRules(rules)).toEqual([])
    expect(botEventTriggerRefusal(signedOutBot, rules)).toBeNull()
    expect(wontFireNote(signedOutBot, rules)).toBeNull()
  })

  it('validates event-specific filters in assertOrcaTrigger and AutomationEventTriggers RPC schema', () => {
    const validTriggers: AutomationOrcaTrigger[] = [
      {
        id: 'on-1',
        source: 'orca',
        event: 'item_closed',
        item: 7,
        bot: 'Ranger',
        status: 'canceled'
      },
      {
        id: 'on-2',
        source: 'orca',
        event: 'item_status_changed',
        item: 7,
        bot: 'Ranger',
        status: 'working'
      },
      {
        id: 'on-3',
        source: 'orca',
        event: 'worker_settled',
        dispatch: 'ctx_c95ef2c238a3',
        item: 7,
        outcome: 'stopped'
      }
    ]

    expect(AutomationEventTriggers.safeParse(validTriggers).success).toBe(true)
    expect(() => assertAutomationEventTriggers(botAutomation(validTriggers))).not.toThrow()

    // --once + --by composes cleanly with Orca triggers.
    const now = Date.parse('2026-12-07T12:00:00Z')
    expect(() =>
      assertAutomationEventTriggers(
        botAutomation([validTriggers[0]!], { once: { by: now + 3_600_000 }, createdAt: now })
      )
    ).not.toThrow()

    // Orca events have no external thread to reply into.
    expect(() =>
      assertAutomationEventTriggers(
        botAutomation([validTriggers[0]!], {
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
        })
      )
    ).toThrow('An Orca lifecycle event has no thread')

    // Invalid RPC payloads are strictly rejected.
    expect(
      AutomationEventTriggers.safeParse([
        { id: 'on-bad', source: 'orca', event: 'item_closed', status: 'working' }
      ]).success
    ).toBe(false)
    expect(
      AutomationEventTriggers.safeParse([
        { id: 'on-bad', source: 'orca', event: 'item_closed', dispatch: 'ctx_1' }
      ]).success
    ).toBe(false)
    expect(
      AutomationEventTriggers.safeParse([
        { id: 'on-bad', source: 'orca', event: 'worker_settled', bot: 'Ranger' }
      ]).success
    ).toBe(false)
    expect(
      AutomationEventTriggers.safeParse([
        { id: 'on-bad', source: 'orca', event: 'worker_settled', item: 0 }
      ]).success
    ).toBe(false)

    // Store-level assertion catches bad item numbers and invalid dispatch IDs.
    expect(() =>
      assertOrcaTrigger({ id: 'on-bad', source: 'orca', event: 'item_closed', item: 0 })
    ).toThrow('positive integer')
    expect(() =>
      assertOrcaTrigger({
        id: 'on-bad',
        source: 'orca',
        event: 'worker_settled',
        dispatch: 'ctx bad id'
      })
    ).toThrow('dispatch= is invalid')
  })

  it('rejects inherited Object.prototype keys in status lookup and mentions Orca events in connectorless refusal copy', () => {
    expect(parseOrcaItemStatus('constructor')).toBeNull()
    expect(parseOrcaItemStatus('toString')).toBeNull()
    expect(parseOrcaItemStatus('__proto__')).toBeNull()
    expect(parseOrcaItemStatus('valueOf')).toBeNull()
    expect(parseOrcaItemStatus('in-progress')).toBe('working')
    expect(parseOrcaItemStatus('cancelled')).toBe('canceled')

    const refusal = botEventTriggerRefusal({ name: 'Ranger' }, [
      { source: 'slack', event: 'mentioned' }
    ])
    expect(refusal).toContain('Orca events')
    expect(refusal).toContain('schedule')
    expect(refusal).toContain('--once --by')
  })
})
