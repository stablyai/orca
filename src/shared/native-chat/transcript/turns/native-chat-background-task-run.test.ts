import { expect, it } from 'vitest'
import { sayBackgroundTaskEnglish } from '../../../agent-status/presentation/background-tasks/background-task-copy'
import { nativeChatBackgroundTaskRun } from './native-chat-background-task-run'

// A call-backed task (ACP handoff) reports stdout; a provider's own task reports a sentence, however long.
it('separates a handed-off call’s stdout from a provider’s outcome sentence', () => {
  const stdout = '{ "id": "item-1" },\n{ "status": "ok" }\n]\n'
  const sentence = `Background command "${'long description '.repeat(8)}" completed (exit code 0)`
  const run = (taskId: string, summary: string) =>
    nativeChatBackgroundTaskRun(
      {
        type: 'background-task',
        taskId,
        parentToolUseId: 'call-1',
        kind: 'command',
        label: 'x',
        state: 'done',
        summary
      },
      sayBackgroundTaskEnglish
    )

  expect(run('call-1', `${stdout}exit code 3`)).toMatchObject({ exitCode: null })
  expect(run('call-1', stdout)).toMatchObject({
    sentence: null,
    commandOutput: stdout.trim(),
    commandOutputLastLine: '{ "status": "ok" }'
  })
  expect(run('call-1', '[]')).toMatchObject({ commandOutputLastLine: '[]' })
  expect(run('task-b7', sentence)).toMatchObject({ sentence, commandOutput: null, exitCode: 0 })
})

// The durable state records a settled failure as blocked; the row must not read as awaiting permission.
it('reports a failed task as failed, not blocked', () => {
  const run = nativeChatBackgroundTaskRun(
    {
      type: 'background-task',
      taskId: 'call-1',
      parentToolUseId: 'call-1',
      kind: 'command',
      label: 'pnpm test',
      state: 'blocked',
      startedAt: 0,
      settledAt: 33_000,
      error: 'FAIL'
    },
    sayBackgroundTaskEnglish
  )
  expect(run).toMatchObject({ dotState: 'failed', status: 'failed · 33s' })
})
