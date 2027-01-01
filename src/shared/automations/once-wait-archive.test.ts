import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../automation-event-triggers'
import { WAIT_EXPIRY_MS } from '../automation-once'
import type { Automation } from './automation-definition'
import { AUTOMATION_RUN_CANCELLED_ERROR, type AutomationRun } from './history/automation-run'
import {
  classifyOnceWait,
  collectEndedOnceWaits,
  isEligibleForOnceWaitAutoArchive
} from './once-wait-archive'
import {
  ActivitySidebarHistoryLimitSchema,
  capActivityHistoryRows,
  DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  resolveActivitySidebarHistoryLimit
} from '../settings/activity-history-limit'
import { buildBotActivity } from '../bots/work/bot-activity-model'
import { BotActivityViewSchema } from '../bots/work/bot-activity-schema'
import type { Bot } from '../bot-types'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import {
  sanitizeLoadedGlobalSettings,
  validateDesktopSettingsUpdate
} from '../desktop-settings/desktop-settings-update-schema'
import { getDefaultSettings } from '../orca-profiles/constants'

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0)
const HOUR = 3_600_000

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Ranger',
    hostId: 'local',
    folder: 'ranger',
    folderWorkspaceId: 'fw-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-1',
    createdAt: NOW - 10 * HOUR,
    updatedAt: NOW - 10 * HOUR,
    ...overrides
  }
}

function makeAutomation(overrides: Partial<Automation> & Pick<Automation, 'id'>): Automation {
  return {
    name: `Wait ${overrides.id}`,
    prompt: 'Check status',
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: folderWorkspaceKey('fw-1'),
    baseBranch: null,
    timezone: 'UTC',
    ...EVENT_ONLY_SCHEDULE,
    enabled: true,
    nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: NOW - 2 * HOUR,
    updatedAt: NOW - 2 * HOUR,
    bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' },
    once: { by: NOW + 2 * HOUR },
    ...overrides
  }
}

function makeRun(
  overrides: Partial<AutomationRun> & Pick<AutomationRun, 'id' | 'automationId' | 'status'>
): AutomationRun {
  return {
    title: 'Run',
    scheduledFor: NOW - HOUR,
    trigger: 'scheduled',
    workspaceId: folderWorkspaceKey('fw-1'),
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    outputSnapshot: null,
    usage: null,
    error: null,
    startedAt: NOW - HOUR,
    dispatchedAt: NOW - HOUR,
    createdAt: NOW - HOUR,
    ...overrides
  }
}

describe('one-time bot wait archive classification', () => {
  it('classifies finished, expired, and cancelled one-time waits as eligible for auto-archive', () => {
    const finished = makeAutomation({ id: 'w-finished', once: { by: NOW + HOUR } })
    const finishedRuns = [makeRun({ id: 'r-1', automationId: 'w-finished', status: 'completed' })]

    const expiredByDeadline = makeAutomation({ id: 'w-expired-by', once: { by: NOW - 1_000 } })
    const expiredNoDeadline = makeAutomation({
      id: 'w-expired-7d',
      createdAt: NOW - WAIT_EXPIRY_MS - 1_000,
      once: {}
    })

    const disabledWait = makeAutomation({
      id: 'w-disabled',
      enabled: false,
      once: { by: NOW + 5 * HOUR }
    })

    const cancelledRunWait = makeAutomation({ id: 'w-cancelled-run', once: { by: NOW + HOUR } })
    const cancelledRuns = [
      makeRun({
        id: 'r-cancel',
        automationId: 'w-cancelled-run',
        status: 'dispatch_failed',
        error: AUTOMATION_RUN_CANCELLED_ERROR
      })
    ]

    expect(classifyOnceWait(finished, finishedRuns, NOW)).toBe('finished')
    expect(isEligibleForOnceWaitAutoArchive(finished, finishedRuns, NOW)).toBe('finished')

    expect(classifyOnceWait(expiredByDeadline, [], NOW)).toBe('expired')
    expect(classifyOnceWait(expiredNoDeadline, [], NOW)).toBe('expired')

    expect(classifyOnceWait(disabledWait, [], NOW)).toBe('cancelled')
    expect(classifyOnceWait(cancelledRunWait, cancelledRuns, NOW)).toBe('cancelled')
  })

  it('strictly preserves pending waits, running jobs, retry-backoff waits, and recurring schedules', () => {
    const pendingBy = makeAutomation({ id: 'w-pending-by', once: { by: NOW + HOUR } })
    const pendingNoBy = makeAutomation({
      id: 'w-pending-noby',
      createdAt: NOW - HOUR,
      once: {}
    })
    const runningPastDeadline = makeAutomation({
      id: 'w-running',
      enabled: false,
      once: { by: NOW - HOUR }
    })
    const runningRuns = [
      makeRun({ id: 'r-running', automationId: 'w-running', status: 'dispatched' })
    ]
    const retrying = makeAutomation({ id: 'w-retrying', once: { by: NOW - 30_000 } })
    const retryRuns = [
      makeRun({
        id: 'r-retry',
        automationId: 'w-retrying',
        status: 'dispatch_failed',
        retryableStartFailure: true,
        createdAt: NOW - 30_000,
        startedAt: NOW - 30_000,
        dispatchedAt: NOW - 30_000
      })
    ]
    const recurringDone = makeAutomation({
      id: 'a-recurring',
      once: undefined,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      enabled: false
    })
    const recurringRuns = [
      makeRun({ id: 'r-rec', automationId: 'a-recurring', status: 'completed' })
    ]

    expect(classifyOnceWait(pendingBy, [], NOW)).toBe('pending')
    expect(classifyOnceWait(pendingNoBy, [], NOW)).toBe('pending')
    expect(classifyOnceWait(runningPastDeadline, runningRuns, NOW)).toBe('running')
    expect(classifyOnceWait(retrying, retryRuns, NOW)).toBe('pending')
    expect(classifyOnceWait(recurringDone, recurringRuns, NOW)).toBe('not-once')

    const eligible = collectEndedOnceWaits(
      [pendingBy, pendingNoBy, runningPastDeadline, retrying, recurringDone],
      new Map([
        ['w-running', runningRuns],
        ['w-retrying', retryRuns],
        ['a-recurring', recurringRuns]
      ]),
      NOW
    )
    expect(eligible).toEqual([])
  })

  it('preserves an enabled expired bot wait when preservePausedBotExpiry is set until bot resumes', () => {
    const pausedBotWait = makeAutomation({
      id: 'w-paused-bot',
      createdAt: NOW - WAIT_EXPIRY_MS - HOUR,
      once: {}
    })
    const pausedSkip = [
      makeRun({
        id: 'r-skip',
        automationId: 'w-paused-bot',
        status: 'skipped_unavailable',
        errorCode: 'botPaused'
      })
    ]
    expect(
      classifyOnceWait(pausedBotWait, pausedSkip, NOW, { preservePausedBotExpiry: true })
    ).toBe('pending')

    const terminalSkip = [
      makeRun({
        id: 'r-missed',
        automationId: 'w-paused-bot',
        status: 'skipped_missed'
      })
    ]
    expect(
      classifyOnceWait(pausedBotWait, terminalSkip, NOW, { preservePausedBotExpiry: true })
    ).toBe('expired')
  })

  it('preserves unclaimed explicit-deadline non-bot waits under preservePausedBotExpiry while expiring undated or settled ones', () => {
    const explicitDeadlineNonBot = makeAutomation({
      id: 'w-nonbot-explicit',
      bot: undefined,
      enabled: true,
      once: { by: NOW - 1_000 }
    })
    const undatedExpiredNonBot = makeAutomation({
      id: 'w-nonbot-undated',
      bot: undefined,
      enabled: true,
      createdAt: NOW - WAIT_EXPIRY_MS - 1_000,
      once: {}
    })

    expect(
      classifyOnceWait(explicitDeadlineNonBot, [], NOW, { preservePausedBotExpiry: true })
    ).toBe('pending')
    expect(classifyOnceWait(undatedExpiredNonBot, [], NOW, { preservePausedBotExpiry: true })).toBe(
      'expired'
    )

    expect(
      classifyOnceWait(
        explicitDeadlineNonBot,
        [
          makeRun({
            id: 'r-nb-missed',
            automationId: 'w-nonbot-explicit',
            status: 'skipped_missed'
          })
        ],
        NOW,
        { preservePausedBotExpiry: true }
      )
    ).toBe('expired')
    expect(
      classifyOnceWait(
        explicitDeadlineNonBot,
        [makeRun({ id: 'r-nb-done', automationId: 'w-nonbot-explicit', status: 'completed' })],
        NOW,
        { preservePausedBotExpiry: true }
      )
    ).toBe('finished')
    expect(
      classifyOnceWait(
        explicitDeadlineNonBot,
        [
          makeRun({
            id: 'r-nb-cancel',
            automationId: 'w-nonbot-explicit',
            status: 'dispatch_failed',
            error: AUTOMATION_RUN_CANCELLED_ERROR
          })
        ],
        NOW,
        { preservePausedBotExpiry: true }
      )
    ).toBe('cancelled')
  })

  it('partitions live waits, ended waits, archived waits, and recurring automations in buildBotActivity', () => {
    const bot = makeBot()
    const recurring = makeAutomation({
      id: 'a-daily',
      once: undefined,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
    })
    const pending = makeAutomation({ id: 'w-live', once: { by: NOW + 3 * HOUR } })
    const running = makeAutomation({ id: 'w-active-run', once: { by: NOW - HOUR } })
    const endedUnarchived = makeAutomation({ id: 'w-ended', once: { by: NOW - 2 * HOUR } })
    const archivedOlder = makeAutomation({
      id: 'w-arch-1',
      enabled: false,
      once: { by: NOW - 5 * HOUR },
      archivedAt: NOW - 4 * HOUR,
      archivedReason: 'finished'
    })
    const archivedNewer = makeAutomation({
      id: 'w-arch-2',
      enabled: false,
      once: { by: NOW - 2 * HOUR },
      archivedAt: NOW - HOUR,
      archivedReason: 'expired'
    })

    const activity = buildBotActivity({
      bot,
      sessions: [],
      links: [],
      workers: [],
      automations: [recurring, pending, running, endedUnarchived, archivedOlder, archivedNewer],
      runs: [
        makeRun({ id: 'r-live', automationId: 'w-active-run', status: 'dispatched' }),
        makeRun({ id: 'r-done', automationId: 'w-ended', status: 'completed' })
      ],
      sessionStatus: () => null,
      now: NOW
    })

    expect(activity.automations.map((r) => r.automation.id)).toEqual(['a-daily'])
    expect(activity.waits.map((r) => r.automation.id)).toEqual(['w-live'])
    expect(activity.inProgress.map((r) => r.key)).toEqual(['run:r-live'])
    expect(activity.endedWaits?.map((r) => r.automation.id)).toEqual(['w-ended'])
    expect(activity.archivedWaits?.map((r) => r.automation.id)).toEqual(['w-arch-2', 'w-arch-1'])
    expect(activity.archivedWaits?.map((r) => r.archivedReason)).toEqual(['expired', 'finished'])
    expect(activity.archivedWaits?.map((r) => r.archivedAt)).toEqual([NOW - HOUR, NOW - 4 * HOUR])
    const parsed = BotActivityViewSchema.parse(activity)
    expect(parsed.archivedWaits?.map((r) => r.archivedReason)).toEqual(['expired', 'finished'])
  })

  it('preserves overdue unclaimed waits for unpaused bots and carries classified ending reasons into endedWaits', () => {
    const overdueUnclaimed = makeAutomation({
      id: 'w-overdue-unclaimed',
      enabled: true,
      once: { by: NOW - 5_000 }
    })
    const futurePending = makeAutomation({
      id: 'w-future',
      enabled: true,
      once: { by: NOW + HOUR }
    })
    const disabledCancelled = makeAutomation({
      id: 'w-disabled-future',
      enabled: false,
      once: { by: NOW + 2 * HOUR }
    })
    const expiredMissed = makeAutomation({
      id: 'w-expired-missed',
      enabled: true,
      once: { by: NOW - HOUR }
    })
    const completedEnded = makeAutomation({
      id: 'w-completed',
      enabled: true,
      once: { by: NOW - 2 * HOUR }
    })

    const unpausedActivity = buildBotActivity({
      bot: makeBot({ paused: false }),
      sessions: [],
      links: [],
      workers: [],
      automations: [
        overdueUnclaimed,
        futurePending,
        disabledCancelled,
        expiredMissed,
        completedEnded
      ],
      runs: [
        makeRun({ id: 'r-missed', automationId: 'w-expired-missed', status: 'skipped_missed' }),
        makeRun({ id: 'r-done', automationId: 'w-completed', status: 'completed' })
      ],
      sessionStatus: () => null,
      now: NOW
    })

    expect(unpausedActivity.waits.map((r) => r.automation.id)).toEqual([
      'w-overdue-unclaimed',
      'w-future'
    ])
    const endedById = new Map(
      (unpausedActivity.endedWaits ?? []).map((row) => [row.automation.id, row.archivedReason])
    )
    expect(endedById.get('w-overdue-unclaimed')).toBeUndefined()
    expect(endedById.get('w-disabled-future')).toBe('cancelled')
    expect(endedById.get('w-expired-missed')).toBe('expired')
    expect(endedById.get('w-completed')).toBe('finished')

    const parsed = BotActivityViewSchema.parse(unpausedActivity)
    const parsedEndedById = new Map(
      (parsed.endedWaits ?? []).map((row) => [row.automation.id, row.archivedReason])
    )
    expect(parsedEndedById.get('w-disabled-future')).toBe('cancelled')
    expect(parsedEndedById.get('w-expired-missed')).toBe('expired')
    expect(parsedEndedById.get('w-completed')).toBe('finished')

    const pausedActivity = buildBotActivity({
      bot: makeBot({ paused: true }),
      sessions: [],
      links: [],
      workers: [],
      automations: [overdueUnclaimed],
      runs: [],
      sessionStatus: () => null,
      now: NOW
    })
    expect(pausedActivity.waits.map((r) => r.automation.id)).toEqual(['w-overdue-unclaimed'])
    expect(pausedActivity.endedWaits).toBeUndefined()
  })
})

describe('activity sidebar history limit setting and render cap', () => {
  it('caps historical entries cleanly without truncating live entries and supports expansion', () => {
    const history = Array.from({ length: 120 }, (_, i) => `hist-${i}`)

    const defaultCap = capActivityHistoryRows(history, DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
    expect(defaultCap.visible).toHaveLength(25)
    expect(defaultCap.hiddenCount).toBe(95)
    expect(defaultCap.totalCount).toBe(120)

    const customCap = capActivityHistoryRows(history, 10)
    expect(customCap.visible).toHaveLength(10)
    expect(customCap.hiddenCount).toBe(110)

    const expanded = capActivityHistoryRows(history, 10, 20)
    expect(expanded.visible).toHaveLength(30)
    expect(expanded.hiddenCount).toBe(90)
  })

  it('validates, clamps, and persists activitySidebarHistoryLimit cleanly', () => {
    expect(resolveActivitySidebarHistoryLimit(undefined)).toBe(
      DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT
    )
    expect(resolveActivitySidebarHistoryLimit(0)).toBe(DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
    expect(resolveActivitySidebarHistoryLimit(-10)).toBe(DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
    expect(resolveActivitySidebarHistoryLimit(Number.NaN)).toBe(
      DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT
    )
    expect(resolveActivitySidebarHistoryLimit(2)).toBe(MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
    expect(resolveActivitySidebarHistoryLimit(999)).toBe(MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
    expect(resolveActivitySidebarHistoryLimit(40)).toBe(40)

    expect(ActivitySidebarHistoryLimitSchema.safeParse(25).success).toBe(true)
    expect(ActivitySidebarHistoryLimitSchema.safeParse(0).success).toBe(false)
    expect(ActivitySidebarHistoryLimitSchema.safeParse(12.5).success).toBe(false)
    expect(ActivitySidebarHistoryLimitSchema.safeParse(500).success).toBe(false)

    expect(validateDesktopSettingsUpdate({ activitySidebarHistoryLimit: 40 })).toEqual({
      activitySidebarHistoryLimit: 40
    })
    expect(() => validateDesktopSettingsUpdate({ activitySidebarHistoryLimit: 0 })).toThrow(
      'Invalid settings update: activitySidebarHistoryLimit'
    )
    expect(() => validateDesktopSettingsUpdate({ activitySidebarHistoryLimit: 999 })).toThrow(
      'Invalid settings update: activitySidebarHistoryLimit'
    )

    const defaults = getDefaultSettings('/tmp/orca-test')
    const repaired = sanitizeLoadedGlobalSettings(
      { ...defaults, activitySidebarHistoryLimit: -5 },
      defaults
    )
    expect(repaired.repaired).toBe(true)
    expect(repaired.settings.activitySidebarHistoryLimit).toBe(
      DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT
    )
  })
})
