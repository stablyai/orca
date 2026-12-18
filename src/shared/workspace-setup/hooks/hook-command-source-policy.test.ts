import { describe, expect, it } from 'vitest'
import { resolveHookCommandSourcePolicy } from './hook-command-source-policy'

describe('resolveHookCommandSourcePolicy', () => {
  it('does not let local-only authority outlive its local commands (#73383)', () => {
    // A cleared local script must not keep local-only authority: shared orca.yaml hooks run again.
    expect(resolveHookCommandSourcePolicy('local-only', { hasLocalScript: false })).toBe(
      'shared-only'
    )
    expect(resolveHookCommandSourcePolicy('local-only', { hasLocalScript: true })).toBe(
      'local-only'
    )
    expect(resolveHookCommandSourcePolicy(undefined, { hasLocalScript: true })).toBe('local-only')
    expect(resolveHookCommandSourcePolicy(undefined, { hasLocalScript: false })).toBe('shared-only')
    expect(resolveHookCommandSourcePolicy('nonsense', { hasLocalScript: false })).toBe(
      'shared-only'
    )
  })
})
