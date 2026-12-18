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
