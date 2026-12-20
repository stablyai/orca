import { describe, expect, it } from 'vitest'
import { planCommitMessageGeneration } from './commit-message-plan'

describe('planCommitMessageGeneration', () => {
  it('omits --model for Codex Config default and respects explicit -c overrides', () => {
    const prompt = 'Write a commit message.'
    const configDefault = planCommitMessageGeneration(
      { agentId: 'codex', model: 'default', thinkingLevel: 'low' },
      prompt
    )
    expect(configDefault).toMatchObject({
      ok: true,
      plan: {
        binary: 'codex',
        args: [
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '-c',
          'model_reasoning_effort=low'
        ],
        stdinPayload: prompt
      }
    })

    const withUserConfig = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentArgs: '-c model=custom-model --config=model_reasoning_effort=high'
      },
      prompt
    )
    expect(withUserConfig).toMatchObject({
      ok: true,
      plan: {
        binary: 'codex',
        args: [
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '-c',
          'model=custom-model',
          '--config=model_reasoning_effort=high'
        ]
      }
    })
  })
})
