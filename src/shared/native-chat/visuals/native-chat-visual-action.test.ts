import { describe, expect, it } from 'vitest'
import { readNativeChatVisualAction } from './native-chat-visual-action'
import { readNativeChatVisualFrameMessage } from './native-chat-visual-shell'

const request = {
  requestId: 'request-1',
  action: 'review_todos',
  fields: { selected: ['todo-1'], note: 'Only adopt the review.', accepted: true }
}

describe('visual action sandbox boundary', () => {
  it('accepts only form values on the current frame channel', () => {
    expect(
      readNativeChatVisualFrameMessage(
        { type: 'orca-visual-action', channel: 'current', request },
        'current'
      )
    ).toEqual({
      kind: 'action',
      request: {
        requestId: 'request-1',
        action: 'review_todos',
        fields: { selected: ['todo-1'], note: 'Only adopt the review.', accepted: true }
      }
    })
    expect(
      readNativeChatVisualFrameMessage(
        { type: 'orca-visual-action', channel: 'old', request },
        'current'
      )
    ).toBeNull()
    expect(
      readNativeChatVisualFrameMessage(
        { type: 'PROMPT', channel: 'current', prompt: '/clear' },
        'current'
      )
    ).toBeNull()
  })
  it('refuses prompts, session routing, nested values and prototype keys', () => {
    expect(readNativeChatVisualAction({ ...request, prompt: '/clear' })).toBeNull()
    expect(readNativeChatVisualAction({ ...request, sessionId: 'other-session' })).toBeNull()
    expect(
      readNativeChatVisualAction({ ...request, fields: { data: { nested: 'command' } } })
    ).toBeNull()
    expect(
      readNativeChatVisualAction({ ...request, fields: JSON.parse('{"__proto__":"bad"}') })
    ).toBeNull()
    expect(readNativeChatVisualAction({ ...request, action: '/clear' })).toBeNull()
  })
  it('bounds payloads and rejects non-JSON values before serialization', () => {
    expect(
      readNativeChatVisualAction({ ...request, fields: { note: 'x'.repeat(2049) } })
    ).toBeNull()
    expect(
      readNativeChatVisualAction({ ...request, fields: { selected: Array(65).fill('x') } })
    ).toBeNull()
    expect(readNativeChatVisualAction({ ...request, fields: { selected: Array(1) } })).toBeNull()
    expect(readNativeChatVisualAction({ ...request, fields: { count: Infinity } })).toBeNull()
    expect(readNativeChatVisualAction({ ...request, fields: { note: BigInt(1) } })).toBeNull()
    expect(
      readNativeChatVisualAction({
        ...request,
        fields: Object.fromEntries(
          Array.from({ length: 64 }, (_, index) => [`field${index}`, 'x'.repeat(200)])
        )
      })
    ).toBeNull()
  })
  it('returns a correlated validation failure without admitting an action', () => {
    expect(
      readNativeChatVisualFrameMessage(
        {
          type: 'orca-visual-action',
          channel: 'current',
          request: { ...request, fields: { note: 'x'.repeat(2049) } }
        },
        'current'
      )
    ).toEqual({ kind: 'invalid-action', requestId: 'request-1' })
    expect(
      readNativeChatVisualFrameMessage(
        {
          type: 'orca-visual-action',
          channel: 'current',
          request: { ...request, requestId: 'x'.repeat(129) }
        },
        'current'
      )
    ).toBeNull()
  })
  it('copies the admitted values so later mutation cannot change the confirmation', () => {
    const input = { ...request, fields: { selected: ['todo-1'] } }
    const admitted = readNativeChatVisualAction(input)
    input.fields.selected.push('todo-2')
    expect(admitted).toEqual({
      requestId: 'request-1',
      action: 'review_todos',
      fields: { selected: ['todo-1'] }
    })
  })
})
