import { describe, expect, it } from 'vitest'
import { diffFromToolCall } from './native-chat-diff'
import { aliasToolInputKeys } from './native-chat-tool-input-alias'
import { nativeChatToolTargetHint } from './native-chat-tool-line-label'

describe('aliasToolInputKeys', () => {
  it('maps a capitalised Path and leaves a canonical one alone', () => {
    expect(aliasToolInputKeys({ Path: '/p/a.cc', StartLine: 1 })).toEqual({
      file_path: '/p/a.cc',
      StartLine: 1
    })
    expect(aliasToolInputKeys({ path: '/p/a.cc' })).toEqual({ path: '/p/a.cc' })
  })

  it('maps every Edits entry to the pair the diff reader takes', () => {
    const input = { Path: '/p/a.cc', Edits: [{ Target: 'one', Replacement: 'ONE' }] }

    expect(diffFromToolCall('edit_file', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'del', text: 'one' },
      { kind: 'add', text: 'ONE' }
    ])
  })

  it('reads a whole-file rewrite as an addition', () => {
    const input = { Path: '/p/a.cc', Replacement: 'one\ntwo' }

    expect(diffFromToolCall('edit_file', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'add', text: 'one' },
      { kind: 'add', text: 'two' }
    ])
  })

  it('keeps the entries of a multi-edit call in order', () => {
    const input = {
      Path: '/p/a.cc',
      Edits: [
        { Target: 'one', Replacement: 'ONE' },
        { Target: 'two', Replacement: 'TWO' }
      ]
    }

    expect(diffFromToolCall('edit_file', input)?.filter((line) => line.kind !== 'meta')).toEqual([
      { kind: 'del', text: 'one' },
      { kind: 'add', text: 'ONE' },
      { kind: 'del', text: 'two' },
      { kind: 'add', text: 'TWO' }
    ])
  })
})

describe('nativeChatToolTargetHint', () => {
  it('shows the task id a manage_task call names, and its action when it has none', () => {
    expect(
      nativeChatToolTargetHint({
        Action: 'status',
        TaskId: '2177a4f0-cf72-4e0f-b19d-cf0d00ad4d1e/task-2824'
      })
    ).toBe('task-2824')
    expect(nativeChatToolTargetHint({ Action: 'list' })).toBe('list')
  })

  it('shows a subagent action, a step title and a goal objective', () => {
    expect(nativeChatToolTargetHint({ Action: 'kill_all' })).toBe('kill_all')
    expect(
      nativeChatToolTargetHint({ steps: [{ title: 'build' }, { title: 'flash the device' }] })
    ).toBe('flash the device')
    expect(nativeChatToolTargetHint({ objective: 'ship the release' })).toBe('ship the release')
  })

  it('shows an MCP tool summary and what a question asks', () => {
    expect(nativeChatToolTargetHint({ toolSummary: 'Inspect current session' })).toBe(
      'Inspect current session'
    )
    expect(nativeChatToolTargetHint({ questions: [{ question: '开蜂窝孔吗？' }] })).toBe(
      '开蜂窝孔吗？'
    )
  })
})
