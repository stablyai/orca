import { describe, expect, it } from 'vitest'
import { wslMoveCutoverFixture } from '../../main/persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { parseWslMoveCutover } from './wsl-move-cutover'

describe("a journaled move's saved focus", () => {
  it('reads as absent when malformed, leaving the journal readable', () => {
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    const parsed = parseWslMoveCutover({
      ...cutover,
      focusBeforePause: { activeWorktreeId: 7, activeWorkspaceExecutionHostId: 'not a host' }
    })
    expect(parsed.migrationId).toBe('move-1')
    expect(parsed.focusBeforePause).toBeUndefined()
  })
})
