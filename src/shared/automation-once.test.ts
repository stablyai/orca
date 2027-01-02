import { describe, expect, it } from 'vitest'
import { onceDeliveryFailed, onceHasActiveManualRerun, onceRunFinished } from './automation-once'
import { summarizeAutomationRunUsage } from './automations/history/automation-usage-summary'
import { MAX_START_ATTEMPTS } from './automations/scheduling/automation-start-retry'
import { buildBotActivity } from './bots/work/bot-activity-model'
import type { Automation } from './automations/automation-definition'
import type { AutomationRun } from './automations/history/automation-run'
import type { Bot } from './bot-types'

const WAIT: Pick<Automation, 'once'> = { once: { by: 10_000 } }

function failedStartRun(index: number, retryable = true): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only inspect lifecycle fields
  return {
    id: `run-${index}`,
    automationId: 'once-1',
    title: 'One-time check',
    scheduledFor: 10_000,
    status: 'dispatch_failed',
    trigger: 'scheduled',
    workspaceId: 'f1',
    sessionKind: 'chat',
    chatSessionId: 'home-chat',
    terminalSessionId: null,
    outputSnapshot: null,
    usage: null,
    error: "Claude couldn't start.",
    startedAt: null,
    dispatchedAt: 10_000 + index * 1_000,
    createdAt: 10_000 + index * 1_000,
    notStarted: true,
    ...(retryable ? { retryableStartFailure: true as const } : {})
  } as AutomationRun
}

describe('automation-once delivery failure lifecycle', () => {
  it('marks a one-time wait as delivery-failed instead of finished once retries are exhausted', () => {
    const runs = Array.from({ length: MAX_START_ATTEMPTS }, (_, idx) => failedStartRun(idx + 1))

    expect(onceDeliveryFailed(WAIT, runs)).toBe(true)
    expect(onceHasActiveManualRerun(WAIT, runs)).toBe(false)
    expect(onceRunFinished(WAIT, runs)).toBe(false)
  })

  it('keeps a wait not-yet-failed while retries remain', () => {
    const runs = Array.from({ length: MAX_START_ATTEMPTS - 1 }, (_, idx) => failedStartRun(idx + 1))

    expect(onceDeliveryFailed(WAIT, runs)).toBe(false)
    expect(onceRunFinished(WAIT, runs)).toBe(false)
  })

  it('tracks an active manual rerun and marks finished only after the rerun completes', () => {
    const failed = Array.from({ length: MAX_START_ATTEMPTS }, (_, idx) => failedStartRun(idx + 1))
    const runningManual: AutomationRun = {
      ...failedStartRun(99, false),
      id: 'manual-1',
      trigger: 'manual',
      status: 'dispatched',
      notStarted: undefined,
      launchedAt: 50_000,
      createdAt: 50_000
    }

    expect(onceDeliveryFailed(WAIT, [...failed, runningManual])).toBe(false)
    expect(onceHasActiveManualRerun(WAIT, [...failed, runningManual])).toBe(true)
    expect(onceRunFinished(WAIT, [...failed, runningManual])).toBe(false)

    const completedManual: AutomationRun = { ...runningManual, status: 'completed' }
    expect(onceDeliveryFailed(WAIT, [...failed, completedManual])).toBe(false)
    expect(onceHasActiveManualRerun(WAIT, [...failed, completedManual])).toBe(false)
    expect(onceRunFinished(WAIT, [...failed, completedManual])).toBe(true)
  })

  it('treats a post-delivery turn failure as finished rather than an undelivered start failure', () => {
    const launchedThenFailed: AutomationRun = {
      ...failedStartRun(1, false),
      notStarted: undefined,
      launchedAt: 10_000,
      error: 'Turn failed midway'
    }

    expect(onceDeliveryFailed(WAIT, [launchedThenFailed])).toBe(false)
    expect(onceRunFinished(WAIT, [launchedThenFailed])).toBe(true)
  })

  it('treats an opened terminal whose prompt delivery failed (notStarted) as delivery-failed', () => {
    const undeliveredTerminal: AutomationRun = {
      ...failedStartRun(1, false),
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: 'term-1',
      launchedAt: 10_000,
      notStarted: true,
      error: 'Prompt was not delivered'
    }

    expect(onceDeliveryFailed(WAIT, [undeliveredTerminal])).toBe(true)
    expect(onceRunFinished(WAIT, [undeliveredTerminal])).toBe(false)

    const failedManualRetry: AutomationRun = {
      ...undeliveredTerminal,
      id: 'manual-retry-1',
      trigger: 'manual',
      createdAt: 20_000
    }
    expect(onceDeliveryFailed(WAIT, [undeliveredTerminal, failedManualRetry])).toBe(true)
    expect(onceRunFinished(WAIT, [undeliveredTerminal, failedManualRetry])).toBe(false)
  })

  it('preserves failing state, latestRunId, and onceRetained after a refused manual retry or during rerun', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot stub for activity model
    const bot = {
      id: 'bot-1',
      name: 'Helper',
      folderWorkspaceId: 'f1',
      chatSessionId: 'home-chat'
    } as Bot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal automation stub for activity model
    const failedOnce = {
      id: 'once-1',
      name: 'Failed reminder',
      enabled: true,
      nextRunAt: 10_000,
      updatedAt: 10_000,
      createdAt: 1_000,
      dtstart: 10_000,
      rrule: '',
      workspaceId: 'f1',
      once: { by: 10_000 },
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
    } as Automation
    const failedRuns = Array.from({ length: MAX_START_ATTEMPTS }, (_, idx) =>
      failedStartRun(idx + 1)
    )
    const refusedManual: AutomationRun = {
      ...failedStartRun(99, false),
      id: 'manual-refused',
      trigger: 'manual',
      status: 'skipped_unavailable',
      notStarted: undefined,
      createdAt: 50_000,
      dispatchedAt: null
    }
    const runsAfterRefusal = [...failedRuns, refusedManual]

    const activity = buildBotActivity({
      bot,
      sessions: [],
      links: [],
      workers: [],
      automations: [failedOnce],
      runs: runsAfterRefusal,
      sessionStatus: () => null
    })
    expect(activity.waits).toMatchObject([
      {
        automation: { id: 'once-1' },
        failing: true,
        latestRunId: `run-${MAX_START_ATTEMPTS}`
      }
    ])
    expect(summarizeAutomationRunUsage(runsAfterRefusal, failedOnce).onceRetained).toBe(true)

    const runningManual: AutomationRun = {
      ...refusedManual,
      id: 'manual-running',
      status: 'dispatched',
      launchedAt: 60_000,
      createdAt: 60_000
    }
    expect(
      summarizeAutomationRunUsage([...failedRuns, runningManual], failedOnce).onceRetained
    ).toBe(true)
  })

  it('surfaces a delivery-failed wait in buildBotActivity waits ahead of pending waits', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot stub for activity model
    const bot = {
      id: 'bot-1',
      name: 'Helper',
      folderWorkspaceId: 'f1',
      chatSessionId: 'home-chat'
    } as Bot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal automation stubs for activity model
    const failedOnce = {
      id: 'once-1',
      name: 'Failed reminder',
      enabled: true,
      nextRunAt: 10_000,
      updatedAt: 10_000,
      createdAt: 1_000,
      dtstart: 10_000,
      rrule: '',
      workspaceId: 'f1',
      once: { by: 10_000 },
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
    } as Automation
    const pendingOnce: Automation = {
      ...failedOnce,
      id: 'once-2',
      name: 'Pending reminder',
      once: { by: 5_000 }
    }
    const runs = Array.from({ length: MAX_START_ATTEMPTS }, (_, idx) => failedStartRun(idx + 1))

    const activity = buildBotActivity({
      bot,
      sessions: [],
      links: [],
      workers: [],
      automations: [pendingOnce, failedOnce],
      runs,
      sessionStatus: () => null
    })

    expect(activity.waits.map((row) => ({ id: row.automation.id, failing: row.failing }))).toEqual([
      { id: 'once-1', failing: true },
      { id: 'once-2', failing: false }
    ])
    expect(activity.waits[0]?.latestRunId).toBe(`run-${MAX_START_ATTEMPTS}`)
  })
})
