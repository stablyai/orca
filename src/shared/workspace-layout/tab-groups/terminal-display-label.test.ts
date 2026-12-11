import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../terminal-tab-types'
import { disambiguatePlainShellTabTitles } from './tab-title-resolution'
import { resolveTerminalDisplayLabel } from './terminal-display-label'

describe('resolveTerminalDisplayLabel', () => {
  const worktreeId = 'repo-1::/Users/dev/orca'
  const makeTerminal = (
    id: string,
    createdAt: number,
    overrides: Partial<TerminalTab> = {}
  ): TerminalTab => ({
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title: 'zsh',
    defaultTitle: `Terminal ${createdAt / 100}`,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt,
    ...overrides
  })
  const makeUnifiedTab = (
    entityId: string,
    overrides: Partial<Parameters<typeof resolveTerminalDisplayLabel>[0]['tab']> = {}
  ) => ({
    entityId,
    worktreeId,
    contentType: 'terminal' as const,
    label: 'zsh',
    customLabel: null,
    quickCommandLabel: null,
    aiVaultTitle: null,
    generatedLabel: null,
    ...overrides
  })

  it('disambiguates colliding plain-shell tabs using either precomputed or on-demand maps', () => {
    const t1 = makeTerminal('t1', 100)
    const t2 = makeTerminal('t2', 200)
    const unified = makeUnifiedTab('t2')

    expect(
      resolveTerminalDisplayLabel({
        tab: unified,
        worktreeTerminalTabs: [t1, t2],
        generatedTitlesEnabled: true,
        fallback: 't2'
      })
    ).toBe('orca · 2')

    const precomputed = disambiguatePlainShellTabTitles([t1, t2], true)
    expect(
      resolveTerminalDisplayLabel({
        tab: unified,
        terminalTab: t2,
        disambiguatedTitles: precomputed,
        generatedTitlesEnabled: true,
        fallback: 't2'
      })
    ).toBe('orca · 2')
  })

  it('merges unified tab overrides over the backing terminal tab and respects liveTitle', () => {
    const t1 = makeTerminal('t1', 100)
    const t2 = makeTerminal('t2', 200, { generatedTitle: 'term-gen' })

    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('t2', { customLabel: 'API server' }),
        worktreeTerminalTabs: [t1, t2],
        generatedTitlesEnabled: true
      })
    ).toBe('API server')

    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('t2', { generatedLabel: 'unified-gen' }),
        worktreeTerminalTabs: [t1, t2],
        generatedTitlesEnabled: true
      })
    ).toBe('unified-gen')

    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('t2', { generatedLabel: 'unified-gen' }),
        worktreeTerminalTabs: [t1, t2],
        generatedTitlesEnabled: false
      })
    ).toBe('orca · 2')

    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('t2', { label: 'zsh' }),
        worktreeTerminalTabs: [t1, t2],
        generatedTitlesEnabled: false,
        liveTitle: 'pnpm dev'
      })
    ).toBe('pnpm dev')
  })

  it('falls back to resolveUnifiedTabLabel when no backing terminal tab exists', () => {
    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('missing', { label: 'zsh' }),
        worktreeTerminalTabs: [],
        generatedTitlesEnabled: true,
        fallback: 'Terminal'
      })
    ).toBe('orca')

    expect(
      resolveTerminalDisplayLabel({
        tab: makeUnifiedTab('missing', { label: '', worktreeId: '' }),
        terminalTab: null,
        generatedTitlesEnabled: true,
        fallback: 'Terminal'
      })
    ).toBe('Terminal')
  })
})
