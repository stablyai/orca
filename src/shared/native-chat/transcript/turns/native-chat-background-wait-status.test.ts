import { describe, expect, it } from 'vitest'
import { nativeChatLiveLineYields } from '../../tools/native-chat-live-step'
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

  it('keeps passive backgroundWait visible under an open reply while yielding to a running tool call', () => {
    const line = {
      thinking: false,
      stopping: false,
      activityText: 'Waiting on 1 command',
      backgroundWait: { backgroundTasks: 1, subagents: 0, commandsOnly: true },
      waitingFor: null
    }
    expect(nativeChatLiveLineYields(line, { kind: 'reply' })).toBe(false)
    expect(nativeChatLiveLineYields(line, { kind: 'quiet', thoughts: [] })).toBe(false)
    expect(
      nativeChatLiveLineYields(line, {
        kind: 'running',
        id: 'call-1',
        call: { type: 'tool-call', name: 'execute', input: {} },
        agentId: null
      })
    ).toBe(true)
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
})
