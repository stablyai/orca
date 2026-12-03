import { describe, expect, it } from 'vitest'
import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import { resolvePaneHeaderTitle, type PaneHeaderTitleSources } from './pane-header-title'

function makeDispatchPrompt(taskId: string, body: string): string {
  return [
    'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.',
    `Your task ID is: ${taskId}`,
    '---',
    '=== TASK ===',
    body
  ].join('\n')
}

describe('resolvePaneHeaderTitle', () => {
  it('never lets a sibling pane inherit the focused pane or tab session title', () => {
    const focusedSessionTitle: AiVaultSessionTitle = {
      agent: 'claude',
      sessionId: 'sess-focused',
      title: 'Fix git fetch maintenance lock',
      kind: 'named'
    }

    const focusedPane = resolvePaneHeaderTitle({
      oscTitle: '\u280b Fix git fetch maintenance lock',
      sessionTitle: focusedSessionTitle,
      agentStatus: {
        agentType: 'claude',
        state: 'working',
        prompt: 'fix the fetch maintenance lock strand',
        providerSession: { id: 'sess-focused' }
      }
    })
    expect(focusedPane).toEqual({
      title: 'Fix git fetch maintenance lock',
      subLabel: 'Claude',
      source: 'conversation'
    })

    // Sibling Codex pane with a different session and bare shell OSC title uses its own prompt, never the focused pane's title.
    const siblingCodex = resolvePaneHeaderTitle({
      oscTitle: 'zsh',
      sessionTitle: focusedSessionTitle,
      agentStatus: {
        agentType: 'codex',
        state: 'waiting',
        prompt: 'Review PR #55199 CI failures. Check logs too.',
        providerSession: { id: 'sess-sibling-codex' }
      }
    })
    expect(siblingCodex).toEqual({
      title: 'Review PR #55199 CI failures',
      subLabel: 'Codex',
      source: 'prompt'
    })

    // Sibling Claude pane without a matching session id falls back to its own agent name, never the focused pane's session title.
    const siblingClaude = resolvePaneHeaderTitle({
      oscTitle: 'Claude Code',
      sessionTitle: focusedSessionTitle,
      agentStatus: {
        agentType: 'claude',
        state: 'done',
        prompt: ''
      }
    })
    expect(siblingClaude).toEqual({
      title: 'Claude',
      subLabel: '',
      source: 'agent'
    })

    // Sibling shell pane never picks up the focused pane's session title.
    const siblingShell = resolvePaneHeaderTitle({
      oscTitle: 'pnpm dev',
      sessionTitle: focusedSessionTitle,
      folderPath: '/Users/dev/demo/web',
      shellName: 'zsh'
    })
    expect(siblingShell).toEqual({
      title: 'pnpm dev',
      subLabel: 'web',
      source: 'shell-title'
    })

    // Explicit null oscTitle suppresses fallback to a stale agentStatus.terminalTitle.
    const suppressedOsc = resolvePaneHeaderTitle({
      oscTitle: null,
      agentStatus: {
        agentType: 'claude',
        state: 'done',
        prompt: '',
        terminalTitle: '\u2733 Stale focused title'
      }
    })
    expect(suppressedOsc).toEqual({
      title: 'Claude',
      subLabel: '',
      source: 'agent'
    })
  })

  it('produces identical output for OSC titles that differ only in spinner or status decoration', () => {
    const baseAgent: Omit<PaneHeaderTitleSources, 'oscTitle'> = {
      agentStatus: {
        agentType: 'claude',
        state: 'working',
        prompt: 'fix git fetch lock'
      }
    }

    const agentVariants = [
      '\u280b Fix git fetch maintenance lock',
      '\u2819 Fix git fetch maintenance lock',
      '\u25d0 Fix git fetch maintenance lock',
      '\u2733 Fix git fetch maintenance lock',
      '* Fix git fetch maintenance lock',
      '. Fix git fetch maintenance lock',
      '\u2726 Fix git fetch maintenance lock',
      '\u25c7 Fix git fetch maintenance lock',
      'Fix git fetch maintenance lock'
    ]

    for (const oscTitle of agentVariants) {
      expect(resolvePaneHeaderTitle({ ...baseAgent, oscTitle })).toEqual({
        title: 'Fix git fetch maintenance lock',
        subLabel: 'Claude',
        source: 'conversation'
      })
    }

    const shellVariants = [
      '\u280b pnpm dev',
      '\u2819 pnpm dev',
      '\u25d1 pnpm dev',
      '* pnpm dev',
      'pnpm dev'
    ]
    for (const oscTitle of shellVariants) {
      expect(
        resolvePaneHeaderTitle({
          oscTitle,
          folderPath: '/Users/dev/demo/web',
          shellName: 'zsh'
        })
      ).toEqual({
        title: 'pnpm dev',
        subLabel: 'web',
        source: 'shell-title'
      })
    }
  })

  it('keeps the same title when going from working to idle and holds sticky conversation names across later prompts', () => {
    const workingConversation = resolvePaneHeaderTitle({
      oscTitle: '\u280b Fix git fetch maintenance lock',
      agentStatus: {
        agentType: 'claude',
        state: 'working',
        prompt: 'fix the fetch maintenance lock strand'
      }
    })
    const idleConversation = resolvePaneHeaderTitle({
      oscTitle: '\u2733 Fix git fetch maintenance lock',
      agentStatus: {
        agentType: 'claude',
        state: 'done',
        prompt: 'fix the fetch maintenance lock strand'
      }
    })
    expect(idleConversation).toEqual(workingConversation)
    expect(idleConversation).toEqual({
      title: 'Fix git fetch maintenance lock',
      subLabel: 'Claude',
      source: 'conversation'
    })

    expect(
      resolvePaneHeaderTitle({
        oscTitle: '\u25a3 OC | Fix login bug',
        agentStatus: { agentType: 'opencode', state: 'done', prompt: '' }
      })
    ).toEqual(
      resolvePaneHeaderTitle({
        oscTitle: '\u280b OC | Fix login bug',
        agentStatus: { agentType: 'opencode', state: 'working', prompt: '' }
      })
    )

    const workingPrompt = resolvePaneHeaderTitle({
      oscTitle: '\u280b Codex',
      agentStatus: {
        agentType: 'codex',
        state: 'working',
        prompt: 'Review PR #55199 CI failures'
      }
    })
    const idlePrompt = resolvePaneHeaderTitle({
      oscTitle: 'Codex Ready',
      agentStatus: {
        agentType: 'codex',
        state: 'done',
        prompt: 'Review PR #55199 CI failures'
      }
    })
    expect(idlePrompt).toEqual(workingPrompt)
    expect(idlePrompt).toEqual({
      title: 'Review PR #55199 CI failures',
      subLabel: 'Codex',
      source: 'prompt'
    })

    // Sticky rule: once rule 3 produced a conversation name, a later prompt does not replace it.
    const stickyAfterLaterPrompt = resolvePaneHeaderTitle({
      oscTitle: 'Claude Code',
      previousConversationName: workingConversation.title,
      autoGenerateTitle: true,
      agentStatus: {
        agentType: 'claude',
        state: 'working',
        prompt: 'also update the changelog'
      }
    })
    expect(stickyAfterLaterPrompt).toEqual({
      title: 'Fix git fetch maintenance lock',
      subLabel: 'Claude',
      source: 'conversation'
    })

    // A new orchestration dispatch on the same pane supersedes the previous sticky name.
    const replacedByNewDispatch = resolvePaneHeaderTitle({
      oscTitle: 'Claude Code',
      previousConversationName: workingConversation.title,
      autoGenerateTitle: true,
      agentStatus: {
        agentType: 'claude',
        state: 'working',
        prompt: makeDispatchPrompt('task_new', 'Build per-pane title resolver'),
        orchestration: {
          taskId: 'task_old',
          dispatchId: 'ctx_old'
        }
      }
    })
    expect(replacedByNewDispatch).toEqual({
      title: 'Build per pane title resolver',
      subLabel: 'Claude',
      source: 'prompt'
    })
  })

  it('follows the 8-tier priority order, rejects bare shell titles, and avoids repeating subLabel', () => {
    const dispatchStatus = {
      agentType: 'claude' as const,
      state: 'working' as const,
      prompt: makeDispatchPrompt('task_1', 'Build resolver'),
      orchestration: {
        taskId: 'task_1',
        dispatchId: 'ctx_1',
        displayName: 'P1 title resolver'
      },
      providerSession: { id: 'sess-1' }
    }
    const matchingSession: AiVaultSessionTitle = {
      agent: 'claude',
      sessionId: 'sess-1',
      title: 'Saved session name',
      kind: 'named'
    }

    // 1. User rename beats orchestration, conversation, prompt, and agent name.
    expect(
      resolvePaneHeaderTitle({
        userTitle: 'My custom pane',
        oscTitle: '\u2733 Live conversation',
        sessionTitle: matchingSession,
        structuredChatName: 'Structured chat name',
        agentStatus: dispatchStatus
      })
    ).toEqual({
      title: 'My custom pane',
      subLabel: 'Claude',
      source: 'rename'
    })

    // 2. Orchestration task beats conversation name and prompt.
    expect(
      resolvePaneHeaderTitle({
        oscTitle: '\u2733 Live conversation',
        sessionTitle: matchingSession,
        structuredChatName: 'Structured chat name',
        agentStatus: dispatchStatus
      })
    ).toEqual({
      title: 'P1 title resolver',
      subLabel: 'Claude',
      source: 'orchestration'
    })

    // 3. Structured chat name and matching sessionTitle beat prompt.
    expect(
      resolvePaneHeaderTitle({
        structuredChatName: 'Refactor layout owner',
        agentType: 'claude',
        agentStatus: {
          agentType: 'claude',
          state: 'done',
          prompt: 'please refactor layout owner'
        }
      })
    ).toEqual({
      title: 'Refactor layout owner',
      subLabel: 'Claude',
      source: 'conversation'
    })

    // 4. Prompt title honors autoGenerateTitle (generated vs first clause).
    expect(
      resolvePaneHeaderTitle({
        autoGenerateTitle: true,
        agentStatus: {
          agentType: 'codex',
          state: 'working',
          prompt: 'please fix the fetch lock bug. also add tests'
        }
      })
    ).toEqual({
      title: 'Fix the fetch lock bug',
      subLabel: 'Codex',
      source: 'prompt'
    })

    // 5. Agent name when no prompt or conversation exists; subLabel omitted to avoid repeat.
    expect(
      resolvePaneHeaderTitle({
        agentType: 'codex'
      })
    ).toEqual({
      title: 'Codex',
      subLabel: '',
      source: 'agent'
    })

    // 6-7. Bare shell titles fall through to folder basename (POSIX and Windows) with shell subLabel.
    const bareShellCases: readonly [string, string][] = [
      ['zsh', 'zsh'],
      ['\u280b zsh', 'zsh'],
      ['-zsh', 'zsh'],
      ['/bin/bash', 'bash'],
      ['pwsh.exe', 'pwsh'],
      ['cmd.exe', 'cmd'],
      ['Terminal 3', '']
    ]
    for (const [oscTitle, expectedSubLabel] of bareShellCases) {
      expect(
        resolvePaneHeaderTitle({
          oscTitle,
          folderPath: 'C:\\Users\\dev\\orca\\'
        })
      ).toEqual({
        title: 'orca',
        subLabel: expectedSubLabel,
        source: 'folder'
      })
    }

    // 8. Ultimate fallback when no shell title or folder exists.
    expect(resolvePaneHeaderTitle({ oscTitle: 'Terminal 1' })).toEqual({
      title: 'Terminal',
      subLabel: '',
      source: 'fallback'
    })
  })
})
