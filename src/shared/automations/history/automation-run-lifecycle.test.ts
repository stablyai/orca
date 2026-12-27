import { describe, expect, it } from 'vitest'
import type {
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationRun,
  AutomationRunDelivery
} from './automation-run'
import {
  automationRunLifecycleFields,
  consecutiveAutomationRunFailures,
  initialAutomationPrecheckState,
  isAutomationRunFailuresMutedSkip,
  CONSECUTIVE_AUTOMATION_RUN_FAILURE_LIMIT
} from './automation-run-lifecycle'

const NOW = 1_800_000_000_000

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Check run 1',
    scheduledFor: NOW - 60_000,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'w1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 't1',
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: NOW - 50_000,
    dispatchedAt: NOW - 40_000,
    createdAt: NOW - 60_000,
    ...overrides
  }
}

const SKIP_PRECHECK: AutomationPrecheckResult = {
  command: 'test -f report.md',
  exitCode: 1,
  timedOut: false,
  durationMs: 5,
  stdout: '',
  stderr: '',
  stdoutTruncated: false,
  stderrTruncated: false,
  error: null,
  startedAt: NOW - 30_000,
  completedAt: NOW - 29_000
}

const SNAPSHOT = {
  format: 'plain_text' as const,
  content: 'Daily report: all green.',
  capturedAt: NOW - 10_000,
  truncated: false
}

describe('initialAutomationPrecheckState', () => {
  it('marks a scheduled run on a precheck automation not_run and everything else not_applicable', () => {
    expect(initialAutomationPrecheckState({ precheck: {} }, 'scheduled')).toBe('not_run')
    expect(initialAutomationPrecheckState({ precheck: {} }, 'manual')).toBe('not_applicable')
    expect(initialAutomationPrecheckState({ precheck: null }, 'scheduled')).toBe('not_applicable')
  })
})

describe('a precheck skip is never an execution or artifact success', () => {
  it('stops at the precheck stage with no executing/artifact/delivery marks', () => {
    const previous = makeRun({
      status: 'dispatching',
      precheckState: 'not_run',
      phases: { scheduled: { at: NOW - 60_000, detail: 'scheduled' } }
    })
    const result: AutomationDispatchResult = {
      runId: 'run-1',
      status: 'skipped_precheck',
      precheckResult: SKIP_PRECHECK,
      precheckState: 'ran_skip'
    }
    const next = makeRun({
      status: 'skipped_precheck',
      precheckResult: SKIP_PRECHECK,
      precheckState: 'ran_skip'
    })
    const fields = automationRunLifecycleFields(previous, result, next, NOW)
    expect(fields.precheckState).toBe('ran_skip')
    expect(fields.phases?.precheck?.detail).toBe('exit 1')
    expect(fields.phases?.executing).toBeUndefined()
    expect(fields.phases?.artifact).toBeUndefined()
    expect(fields.phases?.delivery).toBeUndefined()
    expect(fields.artifact).toBeUndefined()
    expect(fields.verifyState).toBe('not_applicable')
    expect(fields.delivery).toBeUndefined()
    expect(fields.failureStage).toBe('precheck')
  })
})

describe('artifact present + delivery failed, then redelivered', () => {
  const failedDelivery: AutomationRunDelivery = {
    target: 'channel',
    state: 'failed',
    postId: 'run-1',
    at: NOW - 5_000,
    error: "couldn't be posted"
  }

  it('keeps the artifact, marks delivery failed, and a later sent delivery repairs the record', () => {
    const previous = makeRun({
      status: 'dispatched',
      phases: {
        scheduled: { at: NOW - 60_000, detail: 'scheduled' },
        executing: { at: NOW - 40_000 }
      }
    })
    const failed: AutomationDispatchResult = {
      runId: 'run-1',
      status: 'dispatch_failed',
      outputSnapshot: SNAPSHOT,
      delivery: failedDelivery
    }
    const nextFailed = makeRun({ status: 'dispatch_failed', outputSnapshot: SNAPSHOT })
    const fields = automationRunLifecycleFields(previous, failed, nextFailed, NOW)
    expect(fields.artifact).toEqual({ kind: 'output_snapshot', capturedAt: SNAPSHOT.capturedAt })
    expect(fields.verifyState).toBe('unverified')
    expect(fields.delivery?.state).toBe('failed')
    expect(fields.delivery?.postId).toBe('run-1')
    expect(fields.failureStage).toBe('delivery')
    expect(fields.phases?.executing?.at).toBe(NOW - 40_000)

    // Redelivery: same run, same idempotency key, status unchanged, delivery state repaired.
    // `previous` is the stored run with the first update's lifecycle fields already merged.
    const stored = { ...nextFailed, ...fields }
    const repaired: AutomationDispatchResult = {
      runId: 'run-1',
      status: 'dispatch_failed',
      delivery: { ...failedDelivery, state: 'sent', at: NOW, error: null }
    }
    const nextRepaired = makeRun({ status: 'dispatch_failed', outputSnapshot: SNAPSHOT })
    const repairedFields = automationRunLifecycleFields(stored, repaired, nextRepaired, NOW)
    expect(repairedFields.delivery?.state).toBe('sent')
    expect(repairedFields.delivery?.postId).toBe('run-1')
    expect(repairedFields.artifact).toEqual(fields.artifact)
    expect(repairedFields.phases?.executing?.at).toBe(NOW - 40_000)
    expect(repairedFields.phases?.artifact?.at).toBe(SNAPSHOT.capturedAt)
  })
})

describe('a completed run without an artifact stays distinguishable', () => {
  it('records artifact kind none and verify not_applicable when the turn left no output', () => {
    const previous = makeRun({ status: 'dispatched' })
    const result: AutomationDispatchResult = { runId: 'run-1', status: 'completed' }
    const next = makeRun({ status: 'completed' })
    const fields = automationRunLifecycleFields(previous, result, next, NOW)
    expect(fields.artifact).toEqual({ kind: 'none', capturedAt: NOW })
    expect(fields.verifyState).toBe('not_applicable')
    expect(fields.phases?.artifact?.detail).toBe('none')
    expect(fields.failureStage).toBeUndefined()
  })

  it('records an unverified artifact when the turn produced output', () => {
    const previous = makeRun({ status: 'dispatched' })
    const result: AutomationDispatchResult = {
      runId: 'run-1',
      status: 'completed',
      outputSnapshot: SNAPSHOT
    }
    const next = makeRun({ status: 'completed', outputSnapshot: SNAPSHOT })
    const fields = automationRunLifecycleFields(previous, result, next, NOW)
    expect(fields.artifact?.kind).toBe('output_snapshot')
    expect(fields.verifyState).toBe('unverified')
    expect(fields.phases?.artifact?.detail).toBeUndefined()
  })
})

describe('the consecutive-failure breaker', () => {
  const failed = { status: 'dispatch_failed' as const }
  const muted = { status: 'skipped_unavailable' as const, errorCode: 'consecutiveRunFailures' }

  it('counts the newest-first streak of dispatch failures up to the limit', () => {
    expect(CONSECUTIVE_AUTOMATION_RUN_FAILURE_LIMIT).toBe(2)
    expect(consecutiveAutomationRunFailures([failed, failed])).toBe(2)
    expect(consecutiveAutomationRunFailures([failed])).toBe(1)
    // A completed run newer than the failures resets the streak.
    expect(consecutiveAutomationRunFailures([{ status: 'completed' }, failed, failed])).toBe(0)
    // An older completed run still breaks the streak the newer failures sit on.
    expect(consecutiveAutomationRunFailures([failed, { status: 'completed' }, failed])).toBe(1)
    expect(consecutiveAutomationRunFailures([])).toBe(0)
  })

  it('ignores its own folded skip rows so a muted automation stays muted until a real run succeeds', () => {
    expect(consecutiveAutomationRunFailures([muted, failed, failed, muted])).toBe(2)
    expect(isAutomationRunFailuresMutedSkip(muted)).toBe(true)
    expect(
      isAutomationRunFailuresMutedSkip({ status: 'skipped_unavailable', errorCode: 'other' })
    ).toBe(false)
  })
})
