import { describe, expect, it } from 'vitest'
import { parseClaudeModelList } from './claude-model-list-probe'

function listing(models: unknown[]): string {
  return `${JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', response: { models } }
  })}\n`
}

describe('parseClaudeModelList labels', () => {
  it('names aliases and full model ids alike, without the Claude vendor', () => {
    const rows = parseClaudeModelList(
      listing([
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
      listing([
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
      listing([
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
      listing([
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

const BARE_ROUTE = 'ccs-claude-example--claude-opus-5-5'
const VARIANT_ROUTE = `${BARE_ROUTE}[1m]`

describe('parseClaudeModelList context variants', () => {
  it('keeps the explicit 1M variant and the default row distinct', () => {
    const rows = parseClaudeModelList(
      listing([
        {
          value: 'default',
          displayName: 'Default (recommended)',
          resolvedModel: BARE_ROUTE
        },
        {
          value: VARIANT_ROUTE,
          displayName: 'Opus 5.5 (Example Gateway)',
          resolvedModel: BARE_ROUTE
        }
      ])
    )

    expect(rows.map((row) => row.id)).toEqual([VARIANT_ROUTE, BARE_ROUTE])
    expect(rows[0]).toMatchObject({
      id: VARIANT_ROUTE,
      label: 'Opus 5.5 (Example Gateway)',
      resolvedModel: BARE_ROUTE
    })
    expect(rows[1]).toMatchObject({
      id: BARE_ROUTE,
      label: 'Default (recommended)',
      resolvedModel: BARE_ROUTE,
      isDefault: true
    })
  })

  it('does not add a generated bare row beside a context variant', () => {
    const rows = parseClaudeModelList(
      listing([
        {
          value: VARIANT_ROUTE,
          displayName: 'Opus 5.5 (Example Gateway)',
          resolvedModel: BARE_ROUTE
        }
      ])
    )

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: VARIANT_ROUTE, label: 'Opus 5.5 (Example Gateway)' })
  })

  it('still keys a plain alias by the versioned route it runs', () => {
    const rows = parseClaudeModelList(
      listing([
        {
          value: 'opus',
          displayName: 'Opus 5.5',
          resolvedModel: 'claude-opus-5-5'
        }
      ])
    )

    expect(rows.map((row) => row.id)).toEqual(['claude-opus-5-5', 'opus'])
    expect(rows[0]).toMatchObject({ id: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5' })
    expect(rows[1]).toMatchObject({ id: 'opus', resolvedModel: 'claude-opus-5-5' })
  })
})
