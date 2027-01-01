import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MULTI_AGENT_NOTIFICATION_MODE,
  MULTI_AGENT_NOTIFICATION_MODES,
  MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES,
  classifyMultiAgentNotificationEvent,
  createFinalCompletionLedger,
  hasActiveChildWork,
  hasActiveOrchestratedWorkersForParent,
  isMultiAgentNotificationMode,
  isMultiAgentNotificationModeOverride,
  normalizeMultiAgentNotificationMode,
  normalizeMultiAgentNotificationModeOverride,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision
} from './multi-agent-notification-policy'

describe('multi-agent notification mode normalization and override precedence', () => {
  it('defaults to progress mode for omitted or invalid values', () => {
    expect(DEFAULT_MULTI_AGENT_NOTIFICATION_MODE).toBe('progress')
    expect(MULTI_AGENT_NOTIFICATION_MODES).toEqual(['progress', 'final-completion'])
    expect(MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES).toEqual([
      'inherit',
      'progress',
      'final-completion'
    ])
    expect(isMultiAgentNotificationMode('progress')).toBe(true)
    expect(isMultiAgentNotificationMode('final-completion')).toBe(true)
    expect(isMultiAgentNotificationMode('inherit')).toBe(false)
    expect(isMultiAgentNotificationModeOverride('inherit')).toBe(true)
    expect(isMultiAgentNotificationModeOverride('final-completion')).toBe(true)
    expect(isMultiAgentNotificationModeOverride('unknown')).toBe(false)
    expect(normalizeMultiAgentNotificationMode(undefined)).toBe('progress')
    expect(normalizeMultiAgentNotificationMode('invalid')).toBe('progress')
    expect(normalizeMultiAgentNotificationMode('final-completion')).toBe('final-completion')
    expect(normalizeMultiAgentNotificationModeOverride(undefined)).toBe('inherit')
    expect(normalizeMultiAgentNotificationModeOverride('bogus')).toBe('inherit')
    expect(normalizeMultiAgentNotificationModeOverride('final-completion')).toBe('final-completion')
  })

  it('applies per-group > per-bot > global precedence when resolving effective mode', () => {
    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'final-completion'
      })
    ).toBe('final-completion')

    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'progress',
        botOverride: 'final-completion'
      })
    ).toBe('final-completion')

    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'final-completion',
        botOverride: 'inherit'
      })
    ).toBe('final-completion')

    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'progress',
        botOverride: 'final-completion',
        groupOverride: 'progress'
      })
    ).toBe('progress')

    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'progress',
        botOverride: 'progress',
        groupOverride: 'final-completion'
      })
    ).toBe('final-completion')

    expect(
      resolveEffectiveMultiAgentNotificationMode({
        globalMode: 'final-completion',
        groupOverride: 'inherit'
      })
    ).toBe('final-completion')
  })
})

describe('resolveMultiAgentNotificationDecision', () => {
  it('preserves existing notify + unread behavior in default progress mode', () => {
    for (const eventKind of [
      'needs-user-input',
      'intermediate-subtask-turn',
      'inter-agent-reply',
      'final-completion'
    ] as const) {
      expect(
        resolveMultiAgentNotificationDecision({
          mode: 'progress',
          eventKind,
          hasActiveFollowUpWork: true
        })
      ).toMatchObject({
        shouldNotify: true,
        shouldMarkUnread: true
      })
    }
  })

  it('never suppresses user-input, approval, permission, or question prompts in final-completion mode', () => {
    const decision = resolveMultiAgentNotificationDecision({
      mode: 'final-completion',
      eventKind: classifyMultiAgentNotificationEvent({
        isNeedsUserInput: true,
        isIntermediateSubtaskTurn: true,
        isInterAgentReply: true
      }),
      hasActiveFollowUpWork: true,
      completionKey: 'prompt-1',
      lastAnnouncedCompletionKey: 'prompt-1'
    })
    expect(decision).toEqual({
      shouldNotify: true,
      shouldMarkUnread: true,
      reason: 'needs-user-input'
    })
  })

  it('suppresses intermediate subtask turns and inter-agent replies in final-completion mode', () => {
    expect(
      resolveMultiAgentNotificationDecision({
        mode: 'final-completion',
        eventKind: 'intermediate-subtask-turn',
        hasActiveFollowUpWork: true
      })
    ).toEqual({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-active-work'
    })

    expect(
      resolveMultiAgentNotificationDecision({
        mode: 'final-completion',
        eventKind: 'inter-agent-reply',
        hasActiveFollowUpWork: false
      })
    ).toEqual({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-intermediate-turn'
    })

    expect(
      resolveMultiAgentNotificationDecision({
        mode: 'final-completion',
        eventKind: 'final-completion',
        hasActiveFollowUpWork: true
      })
    ).toEqual({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-active-work'
    })
  })

  it('notifies and marks unread once on final completion and deduplicates repeated settle events', () => {
    const first = resolveMultiAgentNotificationDecision({
      mode: 'final-completion',
      eventKind: 'final-completion',
      hasActiveFollowUpWork: false,
      completionKey: 'run-42:turn-9',
      lastAnnouncedCompletionKey: null
    })
    expect(first).toEqual({
      shouldNotify: true,
      shouldMarkUnread: true,
      reason: 'final-completion'
    })

    const duplicate = resolveMultiAgentNotificationDecision({
      mode: 'final-completion',
      eventKind: 'final-completion',
      hasActiveFollowUpWork: false,
      completionKey: 'run-42:turn-9',
      lastAnnouncedCompletionKey: 'run-42:turn-9'
    })
    expect(duplicate).toEqual({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'duplicate-final-completion'
    })
  })
})

describe('active child work, active orchestrated workers, and final completion ledger', () => {
  it('detects active live agent/workflow child work and subagents while ignoring non-blocking background commands and monitors', () => {
    expect(hasActiveChildWork(undefined, undefined, undefined)).toBe(false)
    expect(
      hasActiveChildWork(
        [{ kind: 'agent', membership: 'settled', state: 'done' }],
        [{ state: 'idle' }],
        [{ kind: 'agent', state: 'done' }]
      )
    ).toBe(false)
    // Live agent and workflow child work block final-completion.
    expect(
      hasActiveChildWork(
        [{ kind: 'agent', membership: 'live', state: 'working' }],
        undefined,
        undefined
      )
    ).toBe(true)
    expect(
      hasActiveChildWork(
        [{ kind: 'workflow', membership: 'live', state: 'monitoring' }],
        undefined,
        undefined
      )
    ).toBe(true)
    expect(hasActiveChildWork(undefined, [{ state: 'working' }], undefined)).toBe(true)
    expect(hasActiveChildWork(undefined, undefined, [{ kind: 'agent', state: 'working' }])).toBe(
      true
    )
    expect(hasActiveChildWork(undefined, undefined, [{ kind: 'workflow' }])).toBe(true)
    // Background shell commands (e.g., dev server) and monitors are non-blocking and must not suppress completions (#98724 r1).
    expect(
      hasActiveChildWork(
        [{ kind: 'command', membership: 'live', state: 'monitoring' }],
        undefined,
        undefined
      )
    ).toBe(false)
    expect(
      hasActiveChildWork(
        [{ kind: 'monitor', membership: 'live', state: 'monitoring' }],
        undefined,
        undefined
      )
    ).toBe(false)
    expect(
      hasActiveChildWork(undefined, undefined, [
        { kind: 'command', state: 'monitoring' },
        { kind: 'monitor', state: 'monitoring' },
        { kind: 'unknown' }
      ])
    ).toBe(false)
  })

  it('never suppresses failure completions in final-completion mode', () => {
    const decision = resolveMultiAgentNotificationDecision({
      mode: 'final-completion',
      eventKind: classifyMultiAgentNotificationEvent({
        isNeedsUserInput: false,
        isFailure: true,
        isIntermediateSubtaskTurn: true
      }),
      hasActiveFollowUpWork: true
    })
    expect(decision).toEqual({
      shouldNotify: true,
      shouldMarkUnread: true,
      reason: 'turn-failure'
    })
  })

  it('deduplicates a settled group discussion cycle across different members and resets on new active work or newer personSentAt', () => {
    const ledger = createFinalCompletionLedger<string>()
    expect(
      ledger.claimFinalCompletion('bot-group:1:main', 'turn-alice-1', {
        markCycleSettled: true,
        personSentAt: 100
      })
    ).toBe(true)
    // Second sibling finishing in the same settled cycle is deduplicated even with a distinct turn key.
    expect(
      ledger.isCycleSettled('bot-group:1:main', {
        completionKey: 'turn-bob-1',
        personSentAt: 100
      })
    ).toBe(true)
    expect(
      ledger.claimFinalCompletion('bot-group:1:main', 'turn-bob-1', {
        markCycleSettled: true,
        personSentAt: 100
      })
    ).toBe(false)

    // New user prompt (newer personSentAt) opens a fresh cycle even if status working was missed.
    expect(
      ledger.isCycleSettled('bot-group:1:main', {
        completionKey: 'turn-bob-2',
        personSentAt: 200
      })
    ).toBe(false)
    expect(
      ledger.claimFinalCompletion('bot-group:1:main', 'turn-bob-2', {
        markCycleSettled: true,
        personSentAt: 200
      })
    ).toBe(true)

    // Observing active work also resets the settled cycle.
    ledger.noteActiveWork('bot-group:1:main')
    expect(
      ledger.claimFinalCompletion('bot-group:1:main', 'turn-alice-3', {
        markCycleSettled: true
      })
    ).toBe(true)
  })

  it('detects unsettled non-restored orchestrated workers belonging to a coordinator', () => {
    const contexts = {
      'tab-w1:leaf-1': {
        taskId: 'task-1',
        dispatchId: 'ctx-1',
        dispatchStatus: 'dispatched' as const,
        parentPaneKey: 'tab-coord:leaf-1'
      },
      'tab-w2:leaf-1': {
        taskId: 'task-2',
        dispatchId: 'ctx-2',
        dispatchStatus: 'completed' as const,
        parentPaneKey: 'tab-coord:leaf-1'
      },
      'tab-w3:leaf-1': {
        taskId: 'task-3',
        dispatchId: 'ctx-3',
        dispatchStatus: 'dispatched' as const,
        parentPaneKey: 'tab-coord:leaf-1',
        restoredParentPaneKey: 'tab-coord:leaf-1'
      },
      'tab-w4:leaf-1': {
        taskId: 'task-4',
        dispatchId: 'ctx-4',
        dispatchStatus: 'pending' as const,
        parentTerminalHandle: 'term-handle-coord'
      }
    }

    expect(
      hasActiveOrchestratedWorkersForParent(contexts, { paneKeys: ['tab-coord:leaf-1'] })
    ).toBe(true)
    expect(
      hasActiveOrchestratedWorkersForParent(
        { 'tab-w2:leaf-1': contexts['tab-w2:leaf-1'], 'tab-w3:leaf-1': contexts['tab-w3:leaf-1'] },
        { paneKeys: ['tab-coord:leaf-1'] }
      )
    ).toBe(false)
    expect(
      hasActiveOrchestratedWorkersForParent(
        { 'tab-w4:leaf-1': contexts['tab-w4:leaf-1'] },
        { terminalHandles: ['term-handle-coord'] }
      )
    ).toBe(true)
  })

  it('deduplicates repeated claims and preserves deferred completion until final settlement', () => {
    const ledger = createFinalCompletionLedger<string>()
    ledger.noteActiveWork('group:1')
    ledger.recordDeferredCompletion('group:1', 'alice-reply')

    expect(ledger.takeDeferredCompletion('group:1')).toBe('alice-reply')
    expect(ledger.takeDeferredCompletion('group:1')).toBeUndefined()

    expect(ledger.claimFinalCompletion('group:1', 'turn-1')).toBe(true)
    expect(ledger.claimFinalCompletion('group:1', 'turn-1')).toBe(false)
    expect(ledger.getLastAnnounced('group:1')).toBe('turn-1')

    // Starting a new cycle resets the previous announcement and allows the next cycle to notify.
    ledger.noteActiveWork('group:1')
    expect(ledger.getLastAnnounced('group:1')).toBeNull()
    expect(ledger.claimFinalCompletion('group:1', 'turn-1')).toBe(true)
  })
})
