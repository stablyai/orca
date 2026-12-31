import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { compactAgentStatusLine } from '../presentation/agent-compact-status'
import { agentListStatusNeedsYou } from '../presentation/agent-list-status'
import { agentRowDisplayDotState } from '../../agent-row-dot-state'
import {
  AGENT_WAIT_REASON_MAX_LENGTH,
  normalizeAgentWaitReason,
  validateAgentWaitReason
} from './agent-wait-reason'
import {
  shouldClearWaitReasonOnTransition,
  type StoredAgentWaitReason
} from './agent-wait-reason-lifecycle'
import { resolveAgentWaitReasonDisplay } from './agent-wait-reason-presentation'

function makeEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'Fix flaky CI test',
    updatedAt: 10_000,
    stateStartedAt: 9_000,
    paneKey: 'tab-1:leaf-1',
    stateHistory: [],
    ...overrides
  }
}

describe('validateAgentWaitReason and normalizeAgentWaitReason', () => {
  it('trims whitespace, collapses spaces/tabs, and strips invisible formatting characters', () => {
    expect(validateAgentWaitReason('  Waiting   on\tCI  ')).toEqual({
      ok: true,
      value: 'Waiting on CI'
    })
    expect(validateAgentWaitReason('\u202EWaiting on review\u200B\n')).toEqual({
      ok: true,
      value: 'Waiting on review'
    })
  })

  it('rejects empty, whitespace-only, invisible-only, multiline, control-char, and over-length values', () => {
    expect(validateAgentWaitReason('').ok).toBe(false)
    expect(validateAgentWaitReason('   \t  ').ok).toBe(false)
    expect(validateAgentWaitReason('\u200B\uFEFF').ok).toBe(false)
    expect(validateAgentWaitReason('Waiting on\nCI').ok).toBe(false)
    expect(validateAgentWaitReason('Waiting on\rCI').ok).toBe(false)
    expect(validateAgentWaitReason('Waiting\u001b[31m on CI').ok).toBe(false)
    expect(validateAgentWaitReason('Waiting\u0000 on CI').ok).toBe(false)
    expect(validateAgentWaitReason('a'.repeat(AGENT_WAIT_REASON_MAX_LENGTH)).ok).toBe(true)
    expect(validateAgentWaitReason('a'.repeat(AGENT_WAIT_REASON_MAX_LENGTH + 1)).ok).toBe(false)
  })

  it('defensively sanitizes untrusted wire values into bounded single-line text', () => {
    expect(normalizeAgentWaitReason(undefined)).toBeUndefined()
    expect(normalizeAgentWaitReason(123)).toBeUndefined()
    expect(normalizeAgentWaitReason('  Waiting\u0000 on\nCI  ')).toBe('Waiting on CI')
    expect(normalizeAgentWaitReason('x'.repeat(AGENT_WAIT_REASON_MAX_LENGTH + 20))).toHaveLength(
      AGENT_WAIT_REASON_MAX_LENGTH
    )
  })
})

describe('resolveAgentWaitReasonDisplay and compactAgentStatusLine priority', () => {
  it('shows active wait reason inline over routine tool previews and monitoring while staying out of Needs You', () => {
    const entry = makeEntry({
      state: 'working',
      workingMode: 'monitoring',
      toolName: 'Bash',
      toolInput: 'gh pr checks --watch',
      lastAssistantMessage: 'Checking workflow status...',
      waitReason: 'Waiting on CI'
    })
    expect(resolveAgentWaitReasonDisplay({ entry, state: 'working', presentation: {} })).toBe(
      'Waiting on CI'
    )
    expect(
      compactAgentStatusLine({
        entry,
        state: 'working',
        presentation: {},
        now: 11_000,
        labels: { stopping: 'Stopping…', monitoring: 'Monitoring' }
      })
    ).toBe('Waiting on CI')
    const dotState = agentRowDisplayDotState({ state: 'working', entry })
    expect(dotState).toBe('monitoring')
    expect(agentListStatusNeedsYou(dotState)).toBe(false)
  })

  it('gives real questions, permission prompts, and program attention blocks priority over wait reason', () => {
    const waitingEntry = makeEntry({
      state: 'waiting',
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({ entry: waitingEntry, state: 'waiting', presentation: {} })
    ).toBeNull()

    const blockedEntry = makeEntry({
      state: 'blocked',
      waitReason: 'Waiting on review'
    })
    expect(
      resolveAgentWaitReasonDisplay({ entry: blockedEntry, state: 'blocked', presentation: {} })
    ).toBeNull()

    const attentionEntry = makeEntry({
      state: 'working',
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({
        entry: attentionEntry,
        state: 'working',
        presentation: { attention: { kind: 'permission', message: 'Run rm -rf' } }
      })
    ).toBeNull()

    const promptEntry = makeEntry({
      state: 'working',
      interactivePrompt: '{"question":"Proceed?"}',
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({ entry: promptEntry, state: 'working', presentation: {} })
    ).toBeNull()

    const pendingPromptEntry = makeEntry({
      state: 'working',
      pendingPromptIds: ['prompt-1'],
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({
        entry: pendingPromptEntry,
        state: 'working',
        presentation: {}
      })
    ).toBeNull()
  })

  it('hides wait reason on unverifiable, stopping, failed, or interrupted rows', () => {
    const working = makeEntry({ state: 'working', waitReason: 'Waiting on CI' })
    expect(
      resolveAgentWaitReasonDisplay({ entry: working, state: 'unverifiable', presentation: {} })
    ).toBeNull()

    const stopping = makeEntry({
      state: 'working',
      mainAgent: { state: 'working', stateStartedAt: 9_000, stopping: true },
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({ entry: stopping, state: 'working', presentation: {} })
    ).toBeNull()

    const failed = makeEntry({
      state: 'done',
      mainAgent: { state: 'done', stateStartedAt: 10_000, outcome: 'failure' },
      waitReason: 'Waiting on CI'
    })
    expect(
      resolveAgentWaitReasonDisplay({ entry: failed, state: 'done', presentation: {} })
    ).toBeNull()
  })
})

describe('shouldClearWaitReasonOnTransition', () => {
  const activeWorkingWait: StoredAgentWaitReason = {
    reason: 'Waiting on CI',
    setAt: 10_000,
    setInState: 'working',
    turnStartedAt: 9_000,
    personSentAt: 9_000,
    originToolUseId: 'tool-wait-1',
    originToolName: 'Bash',
    originToolInput: 'orca agent wait-reason "Waiting on CI"'
  }

  it('preserves wait reason across origin CLI tool completion, replays, polling tools, and monitoring', () => {
    // Origin tool PostToolUse finishes without clearing
    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        toolUseId: 'tool-wait-1',
        toolName: undefined
      })
    ).toBe(false)

    // Replay or routine poll re-emission preserves
    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        isReplay: true
      })
    ).toBe(false)

    // Watching CI or sleeping in Bash preserves
    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        toolUseId: 'tool-poll-2',
        toolName: 'Bash',
        toolInput: 'gh pr checks --watch'
      })
    ).toBe(false)

    // Background monitoring preserves
    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        workingMode: 'monitoring',
        turnStartedAt: 9_000,
        personSentAt: 9_000
      })
    ).toBe(false)
  })

  it('clears wait reason on new prompt/turn, substantive editing tool, or turn completion', () => {
    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        hookEventName: 'UserPromptSubmit',
        turnStartedAt: 11_000,
        personSentAt: 11_000
      })
    ).toBe(true)

    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        turnStartedAt: 9_000,
        personSentAt: 12_000
      })
    ).toBe(true)

    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'working',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        toolUseId: 'tool-edit-3',
        toolName: 'Edit',
        toolInput: 'src/app.ts'
      })
    ).toBe(true)

    expect(
      shouldClearWaitReasonOnTransition(activeWorkingWait, {
        nextState: 'done',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        turnEndedAt: 13_000
      })
    ).toBe(true)
  })

  it('preserves wait reason set while idle/done across same-done polls and clears when work resumes', () => {
    const idleWait: StoredAgentWaitReason = {
      reason: 'Waiting on review',
      setAt: 15_000,
      setInState: 'done',
      turnStartedAt: 9_000,
      personSentAt: 9_000,
      turnEndedAt: 14_000
    }

    expect(
      shouldClearWaitReasonOnTransition(idleWait, {
        nextState: 'done',
        turnStartedAt: 9_000,
        personSentAt: 9_000,
        turnEndedAt: 14_000
      })
    ).toBe(false)

    expect(
      shouldClearWaitReasonOnTransition(idleWait, {
        nextState: 'working',
        turnStartedAt: 16_000,
        personSentAt: 16_000
      })
    ).toBe(true)

    expect(
      shouldClearWaitReasonOnTransition(idleWait, {
        nextState: 'done',
        sessionBoundary: true
      })
    ).toBe(true)
  })
})
