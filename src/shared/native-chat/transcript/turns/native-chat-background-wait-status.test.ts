import { describe, expect, it } from 'vitest'
import { nativeChatLiveLine } from '../row-content/native-chat-live-line'
import { formatNativeChatBackgroundWaitLabel } from './native-chat-background-wait-status'
import { selectStructuredAgentTurnActivity } from './native-chat-turn-activity'
import {
  describeNativeChatActiveTurnLabel,
  NATIVE_CHAT_COMPACTING_ACTIVITY
} from './native-chat-turn-status'

describe('native-chat-background-wait-status', () => {
  it('formats English fallback labels for commands, tasks, subagents, and combined waits', () => {
    expect(
      formatNativeChatBackgroundWaitLabel({ backgroundTasks: 1, subagents: 0, commandsOnly: true })
    ).toBe('Waiting on 1 command')
    expect(
      formatNativeChatBackgroundWaitLabel({ backgroundTasks: 3, subagents: 0, commandsOnly: true })
    ).toBe('Waiting on 3 commands')
    expect(formatNativeChatBackgroundWaitLabel({ backgroundTasks: 1, subagents: 0 })).toBe(
      'Waiting on 1 background task'
    )
    expect(formatNativeChatBackgroundWaitLabel({ backgroundTasks: 2, subagents: 0 })).toBe(
      'Waiting on 2 background tasks'
    )
    expect(formatNativeChatBackgroundWaitLabel({ backgroundTasks: 0, subagents: 1 })).toBe(
      'Waiting on 1 subagent'
    )
    expect(formatNativeChatBackgroundWaitLabel({ backgroundTasks: 0, subagents: 2 })).toBe(
      'Waiting on 2 subagents'
    )
    expect(
      formatNativeChatBackgroundWaitLabel({ backgroundTasks: 1, subagents: 2, commandsOnly: true })
    ).toBe('Waiting on 2 subagents and 1 command')
    expect(formatNativeChatBackgroundWaitLabel({ backgroundTasks: 2, subagents: 1 })).toBe(
      'Waiting on 1 subagent and 2 background tasks'
    )
  })

  it('orders stopping, retry, and compacting above passive backgroundWait, and backgroundWait above stale thinking or generic waiting/working', () => {
    const backgroundWait = { backgroundTasks: 1, subagents: 2, commandsOnly: true }

    expect(
      describeNativeChatActiveTurnLabel({
        thinking: false,
        activityText: 'Waiting on 2 subagents and 1 command',
        backgroundWait,
        waitingFor: 'Antigravity'
      })
    ).toEqual({ source: 'backgroundWait', backgroundWait })

    // A thought chunk preceding usage_update can leave `thinking: true` after the model step ends;
    // protocol backgroundWait clears immediately on a new thought chunk, so it outranks stale thinking.
    expect(
      describeNativeChatActiveTurnLabel({
        thinking: true,
        activityText: 'Waiting on 2 subagents and 1 command',
        backgroundWait
      })
    ).toEqual({ source: 'backgroundWait', backgroundWait })

    expect(
      describeNativeChatActiveTurnLabel({
        thinking: false,
        stopping: true,
        activityText: 'Waiting on 2 subagents and 1 command',
        backgroundWait
      })
    ).toEqual({ source: 'status', key: 'stopping' })

    const retry = { kind: 'rate_limited' as const }
    expect(
      describeNativeChatActiveTurnLabel({
        thinking: false,
        retry,
        activityText: 'Waiting on 2 subagents and 1 command',
        backgroundWait
      })
    ).toEqual({ source: 'retry', retry })

    expect(
      describeNativeChatActiveTurnLabel({
        thinking: false,
        activityText: NATIVE_CHAT_COMPACTING_ACTIVITY,
        backgroundWait
      })
    ).toEqual({ source: 'compacting' })
  })

  it('preserves structured backgroundWait through selectStructuredAgentTurnActivity', () => {
    const selected = selectStructuredAgentTurnActivity([], 'turn-1', {
      turnId: 'turn-1',
      text: 'Waiting on 2 subagents',
      backgroundWait: { backgroundTasks: 0, subagents: 2 }
    })
    expect(selected).toEqual({
      kind: 'description',
      text: 'Waiting on 2 subagents',
      backgroundWait: { backgroundTasks: 0, subagents: 2 }
    })
  })

  it('keeps active backgroundWait visible instead of collapsing to live-line space', () => {
    const backgroundWait = { backgroundTasks: 1, subagents: 0, commandsOnly: true }
    const line = nativeChatLiveLine({
      draws: true,
      thinking: false,
      space: true,
      activityText: 'Waiting on 1 command',
      backgroundWait,
      reasoning: () => null
    })
    expect(line).toEqual({
      thinking: false,
      stopping: false,
      activityText: 'Waiting on 1 command',
      retry: null,
      backgroundWait,
      waitingFor: null,
      reasoning: null
    })
  })
})
