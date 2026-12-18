import { describe, expect, it } from 'vitest'
import { getCommitMessageAgentSpec } from './commit-message-agent-spec'
import { planCommitMessageGeneration } from './commit-message-plan'
import { removeSourceControlAiArgumentFlag } from '../recipes/source-control-ai-argument-flags'

describe('planCommitMessageGeneration', () => {
  it('pipes the Cursor prompt on stdin so Windows batch launchers can start it (#8793)', () => {
    const prompt = 'Write a commit message.\n\ndiff --git a/x b/x'
    const result = planCommitMessageGeneration({ agentId: 'cursor', model: 'auto' }, prompt)

    expect(result).toMatchObject({
      ok: true,
      plan: {
        binary: 'cursor-agent',
        args: ['--print', '--mode', 'ask', '--trust', '--output-format', 'text', '--model', 'auto'],
        stdinPayload: prompt
      }
    })
  })

  it('plans headless read-only stdin invocation for Mistral Vibe using config defaults', () => {
    const prompt = 'Write a commit message.\n\ndiff --git a/x b/x'
    const result = planCommitMessageGeneration(
      { agentId: 'mistral-vibe', model: 'default' },
      prompt
    )

    expect(result).toMatchObject({
      ok: true,
      plan: {
        binary: 'vibe',
        label: 'Mistral Vibe',
        stdinPayload: prompt,
        args: [
          '--prompt=',
          '--output',
          'text',
          '--max-turns',
          '1',
          '--approval-policy',
          'ask',
          '--disabled-tools',
          '*'
        ]
      }
    })
  })

  it('appends custom Mistral Vibe recipe args, compacts singletons, and applies override prefixes', () => {
    const prompt = 'Summarize changes.'
    const customArgs = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentArgs: '--model devstral-2 --thinking high --max-price 0.5'
      },
      prompt
    )
    expect(customArgs).toMatchObject({
      ok: true,
      plan: {
        binary: 'vibe',
        args: [
          '--prompt=',
          '--output',
          'text',
          '--max-turns',
          '1',
          '--approval-policy',
          'ask',
          '--disabled-tools',
          '*',
          '--model',
          'devstral-2',
          '--thinking',
          'high',
          '--max-price',
          '0.5'
        ]
      }
    })

    const compacted = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: 'vibe --add-dir /repo --model override-model --thinking low',
        agentArgs: '--model devstral-2 --model duplicate-model --thinking high --thinking medium'
      },
      prompt
    )
    expect(compacted).toMatchObject({
      ok: true,
      plan: {
        binary: 'vibe',
        args: [
          '--add-dir',
          '/repo',
          '--prompt=',
          '--output',
          'text',
          '--max-turns',
          '1',
          '--approval-policy',
          'ask',
          '--disabled-tools',
          '*',
          '--model',
          'devstral-2',
          '--thinking',
          'high'
        ]
      }
    })
  })

  it('strips policy-weakening and mode-conflicting Mistral Vibe flags while keeping unrelated option values', () => {
    const prompt = 'Generate PR title.'
    const result = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride:
          'vibe --auto-approve --yolo --smart-approve --trust -c --continue --setup --check-upgrade --approval-policy auto-approve --agent auto-approve --enabled-tools bash --disabled-tools read_file --output json --prompt "override" -p "override" --prompt-file task.md --resume abc --worktree wt --agent-socket /tmp/s --max-turns 5 --workdir --yolo',
        agentArgs:
          '--auto-approve --yolo --smart-approve --trust -c --continue --setup --check-upgrade --approval-policy auto-approve --agent auto-approve --enabled-tools bash --disabled-tools read_file --output json --prompt "override" -p "override" -p --model devstral-2 --prompt-file task.md --resume abc --worktree wt --agent-socket /tmp/s --max-turns 5 --workdir --yolo'
      },
      prompt
    )

    expect(result).toMatchObject({
      ok: true,
      plan: {
        binary: 'vibe',
        args: [
          '--workdir',
          '--yolo',
          '--prompt=',
          '--output',
          'text',
          '--max-turns',
          '1',
          '--approval-policy',
          'ask',
          '--disabled-tools',
          '*',
          '--model',
          'devstral-2',
          '--workdir',
          '--yolo'
        ]
      }
    })
  })

  it('preserves launcher wrapper flags while stripping Mistral Vibe policy flags in command overrides', () => {
    const prompt = 'Generate commit message.'
    const generatedVibeFlags = [
      '--prompt=',
      '--output',
      'text',
      '--max-turns',
      '1',
      '--approval-policy',
      'ask',
      '--disabled-tools',
      '*'
    ]

    const bashWrapper = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: `bash -c 'exec vibe "$@"' vibe`,
        agentArgs: '-c --auto-approve --model devstral-2'
      },
      prompt
    )
    expect(bashWrapper).toMatchObject({
      ok: true,
      plan: {
        binary: 'bash',
        args: ['-c', 'exec vibe "$@"', 'vibe', ...generatedVibeFlags, '--model', 'devstral-2']
      }
    })

    const bashWrapperWithTrailingVibeFlags = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: `bash -c 'exec vibe "$@"' vibe -c --auto-approve --output json`
      },
      prompt
    )
    expect(bashWrapperWithTrailingVibeFlags).toMatchObject({
      ok: true,
      plan: {
        binary: 'bash',
        args: ['-c', 'exec vibe "$@"', 'vibe', ...generatedVibeFlags]
      }
    })

    const shWrapper = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: `sh -c 'exec vibe "$@"'`
      },
      prompt
    )
    expect(shWrapper).toMatchObject({
      ok: true,
      plan: {
        binary: 'sh',
        args: ['-c', 'exec vibe "$@"', ...generatedVibeFlags]
      }
    })

    const envShWrapper = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: `env -u FOO -- sh -c 'exec vibe "$@"'`
      },
      prompt
    )
    expect(envShWrapper).toMatchObject({
      ok: true,
      plan: {
        binary: 'env',
        args: ['-u', 'FOO', '--', 'sh', '-c', 'exec vibe "$@"', ...generatedVibeFlags]
      }
    })

    const dockerWrapper = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride:
          'docker exec -w /src/vibe -i -p 8080 ctr vibe -c -p override --auto-approve'
      },
      prompt
    )
    expect(dockerWrapper).toMatchObject({
      ok: true,
      plan: {
        binary: 'docker',
        args: ['exec', '-w', '/src/vibe', '-i', '-p', '8080', 'ctr', 'vibe', ...generatedVibeFlags]
      }
    })

    const sudoWrapper = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: 'sudo -E vibe -c --auto-approve'
      },
      prompt
    )
    expect(sudoWrapper).toMatchObject({
      ok: true,
      plan: {
        binary: 'sudo',
        args: ['-E', 'vibe', ...generatedVibeFlags]
      }
    })

    const pathQualifiedBinary = planCommitMessageGeneration(
      {
        agentId: 'mistral-vibe',
        model: 'default',
        agentCommandOverride: '/usr/local/bin/vibe -c --auto-approve'
      },
      prompt
    )
    expect(pathQualifiedBinary).toMatchObject({
      ok: true,
      plan: {
        binary: '/usr/local/bin/vibe',
        args: generatedVibeFlags
      }
    })
  })

  it('removes Mistral Vibe model and thinking flags while preserving --workdir values', () => {
    const spec = getCommitMessageAgentSpec('mistral-vibe')
    expect(spec).toBeDefined()
    if (!spec) {
      return
    }

    expect(
      removeSourceControlAiArgumentFlag(
        '--workdir --model --model devstral-2 --thinking high',
        spec,
        'model'
      )
    ).toEqual({
      agentArgs: '--workdir --model  --thinking high',
      unrecognized: false
    })
    expect(
      removeSourceControlAiArgumentFlag(
        '--workdir --thinking --model devstral-2 --thinking high',
        spec,
        'effort'
      )
    ).toEqual({
      agentArgs: '--workdir --thinking --model devstral-2',
      unrecognized: false
    })
  })
})
