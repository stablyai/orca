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

  expect(run('call-1', 'exit code 3')).toMatchObject({ exitCode: null })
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

// Many "exit code" mentions in a long report made the anchored pattern backtrack quadratically.
it('reads an exit code only from a short one-line report', () => {
  const run = (summary: string) =>
    nativeChatBackgroundTaskRun(
      {
        type: 'background-task',
        taskId: 'task-1',
        kind: 'command',
        label: 'x',
        state: 'blocked',
        summary
      },
      sayBackgroundTaskEnglish
    )
  const mentions = 'exit code 1 '.repeat(200_000)
  expect(run(`${mentions}failed with exit code 7`)).toMatchObject({ exitCode: null })
  expect(run(`${mentions}\ndone`)).toMatchObject({ exitCode: null })
  expect(run('Background command "x" failed with exit code 7')).toMatchObject({ exitCode: 7 })
})
