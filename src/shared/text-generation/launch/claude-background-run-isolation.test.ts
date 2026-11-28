import { describe, expect, it } from 'vitest'
import { planCommitMessageGeneration } from '../../source-control/ai/generation/commit-message-plan'
import {
  runClaudeGenerationAttempts,
  withoutClaudeSessionPersistence,
  type ClaudeGenerationAttempt
} from './claude-background-run-isolation'

const SESSION_FLAG = '--no-session-persistence'
const UNKNOWN_SESSION_FLAG = "error: unknown option '--no-session-persistence'"

describe('Claude one-shot session persistence', () => {
  it('keeps a naming run out of Claude session history (#51998)', () => {
    const result = planCommitMessageGeneration(
      { agentId: 'claude', model: 'sonnet' },
      'Name this chat'
    )

    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.localArgs).toContain(SESSION_FLAG)
    expect(result.plan.args).toContain(SESSION_FLAG)
  })

  it('drops only the rejected persistence flag', () => {
    expect(withoutClaudeSessionPersistence(['-p', SESSION_FLAG, '--model', 'sonnet'])).toEqual([
      '-p',
      '--model',
      'sonnet'
    ])
    expect(
      withoutClaudeSessionPersistence(['-p', SESSION_FLAG, '--append-system-prompt', SESSION_FLAG])
    ).toEqual(['-p', '--append-system-prompt', SESSION_FLAG])
    expect(
      withoutClaudeSessionPersistence(['-p', { value: 'Name this chat', literal: true }])
    ).toEqual(['-p', { value: 'Name this chat', literal: true }])
  })

  it('retries once without the flag when an older CLI rejects it', async () => {
    const seen: ClaudeGenerationAttempt[] = []
    const result = await runClaudeGenerationAttempts({
      agentId: 'claude',
      run: async (attempt) => {
        seen.push(attempt)
        return { exitCode: 1, stdout: '', stderr: UNKNOWN_SESSION_FLAG }
      },
      failedExit: (outcome) => outcome
    })

    expect(seen.map((attempt) => attempt.omitSessionPersistence)).toEqual([false, true])
    expect(result.stderr).toBe(UNKNOWN_SESSION_FLAG)
  })

  it('does not retry when a different option is unknown', async () => {
    let calls = 0
    await runClaudeGenerationAttempts({
      agentId: 'claude',
      run: async () => {
        calls += 1
        return { exitCode: 1, stdout: '', stderr: "error: unknown option '--not-ours'" }
      },
      failedExit: (outcome) => outcome
    })
    expect(calls).toBe(1)
  })
})
