import { describe, expect, it } from 'vitest'
import { UiUpdate } from './client-ui-params'

describe('ui.set task resume snapshots', () => {
  it('keeps known preferences when a newer client adds fields at both levels', () => {
    const update = UiUpdate.parse({
      taskResumeState: {
        futureLayout: 'grid',
        linearQuery: 'release',
        linearContext: { kind: 'view', id: 'v1', workspaceId: 'w1', futureSort: 'date' }
      }
    })

    expect(update).toStrictEqual({
      taskResumeState: {
        linearQuery: 'release',
        linearContext: { kind: 'view', id: 'v1', workspaceId: 'w1' }
      }
    })
  })

  it('only resets the saved snapshot for an explicitly empty object', () => {
    expect(UiUpdate.parse({ taskResumeState: { constructor: 'future' } })).toStrictEqual({})
    expect(UiUpdate.parse({ taskResumeState: {} })).toStrictEqual({ taskResumeState: {} })
  })

  it('omits a malformed snapshot while applying unrelated preferences', () => {
    const update = UiUpdate.parse({
      sidebarWidth: 280,
      taskResumeState: {
        linearQuery: 'release',
        linearContext: { kind: 'unknown', id: 'v1', workspaceId: 'w1' }
      }
    })

    expect(update).toStrictEqual({ sidebarWidth: 280 })
  })

  it('still rejects unknown top-level preferences', () => {
    expect(UiUpdate.safeParse({ sidebarWidth: 280, futureLayout: 'grid' }).success).toBe(false)
  })
})
