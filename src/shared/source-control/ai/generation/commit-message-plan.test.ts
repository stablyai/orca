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
        generatedEffortArgSpan: { index: 5, consumed: 2 },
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
    expect(withUserConfig.ok && withUserConfig.plan.generatedEffortArgSpan).toBeUndefined()

    const withLauncherTerminator = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'npx -- codex',
        agentArgs: '-c model=custom-model --config=model_reasoning_effort=high'
      },
      prompt
    )
    expect(withLauncherTerminator).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '--',
          'codex',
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
    expect(
      withLauncherTerminator.ok && withLauncherTerminator.plan.generatedEffortArgSpan
    ).toBeUndefined()

    const withRecipeTerminator = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'npx -- codex',
        agentArgs: '-- -c model=positional'
      },
      prompt
    )
    expect(withRecipeTerminator).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '--',
          'codex',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '--model',
          'gpt-5.6-terra',
          '-c',
          'model_reasoning_effort=low',
          '--',
          '-c',
          'model=positional'
        ],
        generatedEffortArgSpan: { index: 9, consumed: 2 }
      }
    })

    const withPrefixAfterLauncherTerminator = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride:
          'npx -- codex -c model=custom-model --config=model_reasoning_effort=high'
      },
      prompt
    )
    expect(withPrefixAfterLauncherTerminator).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '--',
          'codex',
          '-c',
          'model=custom-model',
          '--config=model_reasoning_effort=high',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only'
        ]
      }
    })
    expect(
      withPrefixAfterLauncherTerminator.ok &&
        withPrefixAfterLauncherTerminator.plan.generatedEffortArgSpan
    ).toBeUndefined()

    const withPrefixModelOnlyAfterLauncher = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'npx -- codex -c model=custom-model'
      },
      prompt
    )
    expect(withPrefixModelOnlyAfterLauncher).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '--',
          'codex',
          '-c',
          'model=custom-model',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '-c',
          'model_reasoning_effort=low'
        ],
        generatedEffortArgSpan: { index: 9, consumed: 2 }
      }
    })

    const withCodexTerminatorAfterLauncher = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'npx -- codex -- -c model=positional -c model_reasoning_effort=high'
      },
      prompt
    )
    expect(withCodexTerminatorAfterLauncher).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '--',
          'codex',
          '--',
          '-c',
          'model=positional',
          '-c',
          'model_reasoning_effort=high',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '--model',
          'gpt-5.6-terra',
          '-c',
          'model_reasoning_effort=low'
        ],
        generatedEffortArgSpan: { index: 14, consumed: 2 }
      }
    })

    const withDirectCodexTerminator = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'codex -- -c model=positional'
      },
      prompt
    )
    expect(withDirectCodexTerminator).toMatchObject({
      ok: true,
      plan: {
        binary: 'codex',
        args: [
          '--',
          '-c',
          'model=positional',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '--model',
          'gpt-5.6-terra',
          '-c',
          'model_reasoning_effort=low'
        ],
        generatedEffortArgSpan: { index: 10, consumed: 2 }
      }
    })

    const withLauncherConfigBeforeCodex = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride: 'npx -c model=launcher -- codex'
      },
      prompt
    )
    expect(withLauncherConfigBeforeCodex).toMatchObject({
      ok: true,
      plan: {
        binary: 'npx',
        args: [
          '-c',
          'model=launcher',
          '--',
          'codex',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only',
          '--model',
          'gpt-5.6-terra',
          '-c',
          'model_reasoning_effort=low'
        ],
        generatedEffortArgSpan: { index: 11, consumed: 2 }
      }
    })

    const withCustomWrapperAfterLauncher = planCommitMessageGeneration(
      {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        thinkingLevel: 'low',
        agentCommandOverride:
          'mise exec -- my-codex -c model=custom-model --config=model_reasoning_effort=high'
      },
      prompt
    )
    expect(withCustomWrapperAfterLauncher).toMatchObject({
      ok: true,
      plan: {
        binary: 'mise',
        args: [
          'exec',
          '--',
          'my-codex',
          '-c',
          'model=custom-model',
          '--config=model_reasoning_effort=high',
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          '-s',
          'read-only'
        ]
      }
    })
    expect(
      withCustomWrapperAfterLauncher.ok &&
        withCustomWrapperAfterLauncher.plan.generatedEffortArgSpan
    ).toBeUndefined()
  })
})
