import { describe, expect, it } from 'vitest'
import { resolvePaneHeaderTitle } from '../../agent-status/presentation/pane-header-title'
import { resolveTerminalTabTitle, resolveUnifiedTabLabel } from './tab-title-resolution'

const ORCA_WORKTREE = 'repo-1::/Users/dev/code/orca'
const FOLDER_WORKSPACE =
  'repo-1::/Users/dev/demo/web::workspace:11111111-1111-4111-8111-111111111111'
const WINDOWS_WORKTREE = 'repo-1::C:\\Users\\dev\\orca'

describe('tab-title-resolution', () => {
  it('matches the focused pane header folder name for plain shell tabs', () => {
    const cases = [
      {
        title: 'Terminal 2',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: 'Terminal 1',
        defaultTitle: 'Terminal 1',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: 'zsh',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: '-zsh',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: '/bin/bash',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: 'pwsh.exe',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      {
        title: 'MINGW64:/c/Users/dev/orca',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/orca',
        expected: 'orca'
      },
      { title: '', defaultTitle: 'Terminal 2', folder: '/Users/dev/code/orca', expected: 'orca' }
    ]

    for (const c of cases) {
      const paneHeader = resolvePaneHeaderTitle({
        oscTitle: c.title,
        defaultTitle: c.defaultTitle,
        folderPath: c.folder
      }).title
      const tabTitle = resolveTerminalTabTitle(
        {
          title: c.title,
          defaultTitle: c.defaultTitle,
          worktreeId: ORCA_WORKTREE
        },
        true,
        c.defaultTitle
      )
      expect(paneHeader).toBe(c.expected)
      expect(tabTitle).toBe(paneHeader)
    }
  })

  it('prefers startupCwd over worktree path and handles folder workspaces and Windows paths', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          worktreeId: ORCA_WORKTREE,
          startupCwd: '/Users/dev/code/orca/apps/desktop'
        },
        true
      )
    ).toBe('desktop')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          worktreeId: FOLDER_WORKSPACE
        },
        true
      )
    ).toBe('web')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          worktreeId: WINDOWS_WORKTREE
        },
        true
      )
    ).toBe('orca')
  })

  it('keeps user renames, quick commands, agent titles, and meaningful shell titles winning', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Backend',
          quickCommandLabel: 'Dev Server',
          aiVaultTitle: {
            title: 'Session Name',
            kind: 'named',
            agent: 'claude',
            sessionId: 'sess-1'
          },
          generatedTitle: 'Generated Name',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Backend')

    // Even an explicit user rename to "Terminal 2" is preserved.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Terminal 2',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Terminal 2')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          quickCommandLabel: 'Dev Server',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Dev Server')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          aiVaultTitle: {
            title: 'Fix git fetch lock',
            kind: 'named',
            agent: 'claude',
            sessionId: 'sess-2'
          },
          quickCommandLabel: 'Dev Server',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Fix git fetch lock')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          generatedTitle: 'Investigate CI failure',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Investigate CI failure')

    // Generated titles disabled -> plain shell falls back to folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          generatedTitle: 'Investigate CI failure',
          worktreeId: ORCA_WORKTREE
        },
        false
      )
    ).toBe('orca')

    // Meaningful shell title wins over folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'pnpm dev',
          defaultTitle: 'Terminal 2',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('pnpm dev')

    // Live agent OSC title keeps its raw leading decoration for tab agent/activity hooks.
    expect(
      resolveTerminalTabTitle(
        {
          title: '⠂ Fix git fetch maintenance lock',
          defaultTitle: 'Terminal 1',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('⠂ Fix git fetch maintenance lock')

    // Bare agent status glyph is not replaced by folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: '✳',
          defaultTitle: 'Terminal 1',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('✳')

    // A tab launched for an agent is not a plain shell tab.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          launchAgent: 'claude',
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Terminal 1')
  })

  it('restores saved plain-shell tabs to their folder name while keeping saved custom and shell titles', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: null,
          worktreeId: ORCA_WORKTREE
        },
        false
      )
    ).toBe('orca')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'pnpm dev',
          defaultTitle: 'Terminal 2',
          customTitle: null,
          worktreeId: ORCA_WORKTREE
        },
        false
      )
    ).toBe('pnpm dev')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Logs',
          worktreeId: ORCA_WORKTREE
        },
        false
      )
    ).toBe('Logs')
  })

  it('falls back to live title or caller fallback when no folder path is available', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          worktreeId: 'wt-without-path'
        },
        true,
        'Terminal'
      )
    ).toBe('Terminal 2')

    expect(
      resolveTerminalTabTitle(
        {
          title: '',
          defaultTitle: 'Terminal 2'
        },
        true,
        'Terminal'
      )
    ).toBe('Terminal')
  })

  it('applies folder fallback to terminal unified tabs only, never editor or browser tabs', () => {
    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'terminal',
          label: 'Terminal 2',
          customLabel: null,
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('orca')

    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'editor',
          label: 'zsh',
          customLabel: null,
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('zsh')

    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'browser',
          label: 'Terminal 1',
          customLabel: null,
          worktreeId: ORCA_WORKTREE
        },
        true
      )
    ).toBe('Terminal 1')
  })
})
