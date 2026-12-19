import { describe, expect, it } from 'vitest'
import { parseClaudeModelList } from './claude-model-list-probe'
import { CLAUDE_WINDOW_SUFFIX_LISTINGS, claudeModelListing } from './claude-model-list.test-fixture'

describe('parseClaudeModelList escape prefix', () => {
  it('reads a listing glued behind the terminal escapes a Command prints before Claude starts', () => {
    const stdout = `\u001b]6;1;bg;red;brightness;13\u0007\u001b]0;claude\u0007${claudeModelListing([
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' }
    ])}`
    expect(parseClaudeModelList(stdout).map((row) => [row.id, row.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['opus', 'Opus']
    ])
  })
})

describe('parseClaudeModelList labels', () => {
  it('names aliases and full model ids alike, without the Claude vendor', () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        {
          value: 'default',
          displayName: 'Default (recommended)',
          resolvedModel: 'claude-sonnet-5'
        },
        { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' },
        {
          value: 'claude-fable-5-2',
          displayName: 'Claude Fable 5.2',
          resolvedModel: 'claude-fable-5-2'
        },
        { value: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' },
        { value: 'claude-opus-4-8', displayName: 'Claude Opus 4.8' }
      ])
    )
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-fable-5-2', 'Fable 5.2'],
      ['claude-sonnet-5', 'Sonnet 5'],
      ['claude-opus-4-8', 'Opus 4.8'],
      ['opus', 'Opus']
    ])
  })

  it('keeps version-first legacy names and labels without a vendor as the CLI wrote them', () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        { value: 'claude-3-5-sonnet-20241022', displayName: 'Claude 3.5 Sonnet' },
        { value: 'my-gateway-model', displayName: 'Team Gateway' },
        { value: 'custom-route', displayName: 'Claude via Gateway' }
      ])
    )
    expect(rows.map((row) => row.label)).toEqual([
      'Claude 3.5 Sonnet',
      'Team Gateway',
      'Claude via Gateway'
    ])
  })

  it('lists a window-suffixed pick once, as the default it runs, without taking the plain row name', () => {
    for (const { models, rows } of CLAUDE_WINDOW_SUFFIX_LISTINGS) {
      expect(
        parseClaudeModelList(claudeModelListing(models)).map((row) => [
          row.id,
          row.label,
          row.isDefault === true
        ])
      ).toEqual(rows)
    }
  })

  it('keeps the [1m] suffix when an alias resolves to a windowless model id', () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        { value: 'opus[1m]', displayName: 'Opus (1M context)', resolvedModel: 'claude-opus-5-5' }
      ])
    )
    expect(rows.map((row) => [row.id, row.label, row.resolvedModel])).toEqual([
      ['claude-opus-5-5[1m]', 'Opus 5.5 (1M context)', 'claude-opus-5-5[1m]'],
      ['opus[1m]', 'Opus (1M context)', 'claude-opus-5-5[1m]']
    ])
  })

  it("names an alias from its own id when the CLI gives it a listed row's name", () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
        { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5' }
      ])
    )
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-opus-5', 'Opus 5'],
      ['opus', 'Opus']
    ])
  })

  it('disambiguates further when the alias fallback label is also taken by another listed row', () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        { value: 'custom-opus', displayName: 'Opus' },
        { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
        { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5' }
      ])
    )
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      ['custom-opus', 'Opus'],
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-opus-5', 'Opus 5'],
      ['opus', 'Opus (opus)']
    ])
  })
})
