import { describe, expect, it } from 'vitest'
import {
  FREEHAND_QUEUED_TURN_GRACE_MS,
  FreehandScreenStatusTracker,
  readFreehandScreenActivity,
  type FreehandPreviousStatus
} from './freehand-screen-status'

const IDLE_SCREEN = [
  '✓ Worked for 2s',
  '',
  '────────────────────────────────────────',
  '› Ask anything · / commands · @ files',
  '────────────────────────────────────────',
  '  gpt-5.4   ? for shortcuts      12% context'
]

const BUSY_THINKING_SCREEN = [
  ' ┆',
  ' ● Thinking…  1s · esc to interrupt',
  '',
  '────────────────────────────────────────',
  '› Write to the model; it reads this before its next step',
  '────────────────────────────────────────',
  '  gpt-5.4   enter queues a message      12% context'
]

const BUSY_NARROW_SCREEN = [
  ' ● Writing…  4s · ↓ 120 tokens · esc to interrupt',
  '',
  '────────────────────────────────────────',
  '› queued follow-up draft',
  '────────────────────────────────────────',
  '  gpt-5.4'
]

const READY_SCREEN_STATE = { insideFrame: false, hasPartialEscapeTail: false }

describe('FreehandScreenStatusTracker', () => {
  it('reads busy and idle composer frames while ignoring scrollback text above the composer', () => {
    expect(readFreehandScreenActivity(IDLE_SCREEN)).toBe('idle')
    expect(readFreehandScreenActivity(BUSY_THINKING_SCREEN)).toBe('working')
    expect(readFreehandScreenActivity(BUSY_NARROW_SCREEN)).toBe('working')

    const scrollbackMentioningBusy = [
      'Assistant explained: enter queues a message and esc to interrupt',
      '',
      ...IDLE_SCREEN
    ]
    expect(readFreehandScreenActivity(scrollbackMentioningBusy)).toBe('idle')
  })

  it('transitions to working while thinking on text-only turns and yields to post_turn on completion', () => {
    const tracker = new FreehandScreenStatusTracker()
    let current: FreehandPreviousStatus | undefined

    // Startup idle never fabricates a done row.
    expect(
      tracker.observe(
        () => IDLE_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        1_000
      )
    ).toBeNull()

    // Turn 1 starts thinking (no pre_bash hook yet) -> immediately working.
    const turn1Working = tracker.observe(
      () => BUSY_THINKING_SCREEN,
      () => current,
      READY_SCREEN_STATE,
      2_000
    )
    expect(turn1Working).toEqual({ state: 'working', agentType: 'freehand', prompt: '' })
    current = {
      state: 'working',
      agentType: 'freehand',
      prompt: 'explain foo',
      model: 'gpt-5.4',
      receivedAt: 2_000
    }

    // Subsequent animation ticks while already working do not clobber hook prompt/tool fields.
    expect(
      tracker.observe(
        () => BUSY_THINKING_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        2_120
      )
    ).toBeNull()

    // post_turn hook settles Turn 1 before Freehand repaints the idle composer.
    current = {
      state: 'done',
      agentType: 'freehand',
      prompt: 'explain foo',
      model: 'gpt-5.4',
      receivedAt: 3_000,
      turnEndedAt: 3_000
    }
    // Stale pre-post_turn busy frame is ignored.
    expect(
      tracker.observe(
        () => BUSY_THINKING_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        2_990
      )
    ).toBeNull()
    // Trailing busy repaint right after post_turn (before idle paint) is ignored within grace window.
    expect(
      tracker.observe(
        () => BUSY_THINKING_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        3_050
      )
    ).toBeNull()
    // Idle composer after post_turn resets internal state without overwriting the hook done row.
    expect(
      tracker.observe(
        () => IDLE_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        3_060
      )
    ).toBeNull()

    // Turn 2 starts thinking -> immediately transitions from done back to working.
    const turn2Working = tracker.observe(
      () => BUSY_THINKING_SCREEN,
      () => current,
      READY_SCREEN_STATE,
      4_000
    )
    expect(turn2Working).toEqual({
      state: 'working',
      agentType: 'freehand',
      prompt: '',
      model: 'gpt-5.4'
    })
  })

  it('settles working back to done when a turn returns to idle without post_turn (e.g. Esc interrupt)', () => {
    const tracker = new FreehandScreenStatusTracker()
    let current: FreehandPreviousStatus | undefined

    expect(
      tracker.observe(
        () => BUSY_THINKING_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        1_000
      )
    ).toEqual({
      state: 'working',
      agentType: 'freehand',
      prompt: ''
    })
    current = {
      state: 'working',
      agentType: 'freehand',
      prompt: 'run build',
      model: 'gpt-5.4',
      receivedAt: 1_050
    }

    expect(
      tracker.observe(
        () => IDLE_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        1_500
      )
    ).toEqual({
      state: 'done',
      agentType: 'freehand',
      prompt: 'run build',
      model: 'gpt-5.4'
    })
  })

  it('detects a queued follow-up turn that stays busy past the post_turn grace window', () => {
    const tracker = new FreehandScreenStatusTracker()
    let current: FreehandPreviousStatus | undefined

    tracker.observe(
      () => BUSY_THINKING_SCREEN,
      () => current,
      READY_SCREEN_STATE,
      1_000
    )
    current = {
      state: 'done',
      agentType: 'freehand',
      prompt: 'first',
      model: 'gpt-5.4',
      receivedAt: 2_000,
      turnEndedAt: 2_000
    }
    expect(
      tracker.observe(
        () => BUSY_THINKING_SCREEN,
        () => current,
        READY_SCREEN_STATE,
        2_000 + FREEHAND_QUEUED_TURN_GRACE_MS
      )
    ).toEqual({
      state: 'working',
      agentType: 'freehand',
      prompt: '',
      model: 'gpt-5.4'
    })
  })
})
