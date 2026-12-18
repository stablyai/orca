import { describe, expect, it } from 'vitest'
import { parseClaudeModelList } from './claude-model-list-probe'
import { claudeModelListing } from './claude-model-list.test-fixture'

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

  it('keeps the CLI name when a gateway row only adds a context-window suffix', () => {
    const rows = parseClaudeModelList(
      claudeModelListing([
        {
          value: 'gateway/claude/claude-opus-5-5[1m]',
          displayName: 'Claude Opus 5.5',
          resolvedModel: 'gateway/claude/claude-opus-5-5'
        },
        { value: 'gateway/codex/gpt-6.3-astra', displayName: 'GPT-6.3 Astra' }
      ])
    )
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      ['gateway/claude/claude-opus-5-5', 'Opus 5.5'],
      ['gateway/codex/gpt-6.3-astra', 'GPT-6.3 Astra']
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
