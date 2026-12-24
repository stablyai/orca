import { describe, expect, it } from 'vitest'
import { formatWorkspaceCleanupKeepCause } from './workspace-cleanup-verdict-labels'

describe('formatWorkspaceCleanupKeepCause', () => {
  it('names a one-day wait in the singular', () => {
    expect(formatWorkspaceCleanupKeepCause('waiting', { elapsedDays: 0, afterDays: 1 })).toBe(
      'waiting 0 of 1 day'
    )
    expect(formatWorkspaceCleanupKeepCause('waiting', { elapsedDays: 12, afterDays: 30 })).toBe(
      'waiting 12 of 30 days'
    )
  })
})
