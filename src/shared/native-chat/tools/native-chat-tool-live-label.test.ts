import { describe, expect, it } from 'vitest'
import { selectActiveToolCall } from './native-chat-tool-activity'
import { nativeChatToolCategory, nativeChatToolIconName } from './native-chat-tool-icon'
import { formatNativeChatLiveToolLabel } from './native-chat-tool-line-label'
import { nativeChatToolRunHeader } from './native-chat-tool-run-header'

describe('plan-mode classification and live tool labels', () => {
  it('classifies enter_plan_mode and exit_plan_mode as todoList', () => {
    expect(nativeChatToolCategory('enter_plan_mode')).toBe('todoList')
    expect(nativeChatToolCategory('exit_plan_mode')).toBe('todoList')
    expect(nativeChatToolIconName('exit_plan_mode')).toBe('list-checks')
  })

  it('formats exit_plan_mode and read_file live labels without raw JSON', () => {
    const exitPlan = {
      type: 'tool-call' as const,
      callId: 'plan-1',
      name: 'exit_plan_mode',
      state: 'completed' as const,
      input: { plan: 'Ship Wave 2 landing pages\n\n- Audit routes' }
    }
    expect(formatNativeChatLiveToolLabel(exitPlan, { running: true })).toEqual({
      label: 'Updating the plan Ship Wave 2 landing pages',
      command: null
    })
    expect(
      formatNativeChatLiveToolLabel(exitPlan, {
        running: false,
        translateVerb: (verb) => (verb === 'updatedPlan' ? 'Plan saved' : verb)
      })
    ).toEqual({
      label: 'Plan saved Ship Wave 2 landing pages',
      command: null
    })
    expect(
      nativeChatToolRunHeader([exitPlan], { activeTurnIsWorking: true, trailing: true })
        .latestCallLabel
    ).toBe('Updated the plan Ship Wave 2 landing pages')

    expect(
      formatNativeChatLiveToolLabel(
        {
          type: 'tool-call',
          callId: 'read-1',
          name: 'read_file',
          state: 'completed',
          input: { path: '/workspace/app/apps/web/components/landing/IntentLanding.module.css' }
        },
        { running: false }
      )
    ).toEqual({
      label: 'Read IntentLanding.module.css',
      command: '/workspace/app/apps/web/components/landing/IntentLanding.module.css'
    })
  })

  it('preserves full command text for shell calls', () => {
    expect(
      formatNativeChatLiveToolLabel(
        {
          type: 'tool-call',
          callId: 'cmd-1',
          name: 'bash',
          state: 'running',
          input: { command: 'git status --short', description: 'Check working tree' }
        },
        { running: true }
      )
    ).toEqual({
      label: 'Check working tree',
      command: 'git status --short'
    })
  })

  it('ignores stateless tool calls that already have a paired tool result', () => {
    const call = {
      type: 'tool-call' as const,
      callId: 'done-1',
      name: 'bash',
      input: { command: 'echo ok' }
    }
    const result = {
      type: 'tool-result' as const,
      callId: 'done-1',
      output: 'ok'
    }
    expect(selectActiveToolCall([call], { activeTurnIsWorking: true })).toBe(call)
    expect(selectActiveToolCall([call, result], { activeTurnIsWorking: true })).toBeNull()
  })

  it('uses failed verbs for stateless calls paired with an error result', () => {
    const call = {
      type: 'tool-call' as const,
      callId: 'edit-1',
      name: 'Edit',
      input: { file_path: '/workspace/foo.ts' }
    }
    const result = {
      type: 'tool-result' as const,
      callId: 'edit-1',
      output: 'permission denied',
      isError: true
    }
    expect(formatNativeChatLiveToolLabel(call, { running: false, result })).toEqual({
      label: 'Tried to edit foo.ts',
      command: '/workspace/foo.ts'
    })
    expect(
      nativeChatToolRunHeader([call, result], { activeTurnIsWorking: true, trailing: true })
        .latestCallLabel
    ).toBe('Tried to edit foo.ts')
  })
})
