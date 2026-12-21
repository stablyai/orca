import { afterEach, describe, expect, it, vi } from 'vitest'

import { openStructuredAgentSession } from './open-structured-agent-session'
import type {
  StructuredSessionOpenDeps,
  StructuredSessionOpenResult,
  StructuredSessionOpenTab
} from './structured-session-open-types'

const WORKTREE = 'wt-late-tab'
const SESSION = 'session-late-tab'
const TAB: StructuredSessionOpenTab = { id: `tab:${SESSION}`, sessionId: SESSION, agent: 'codex' }

type DepsProbe = {
  deps: StructuredSessionOpenDeps
  counts: { refresh: number; reveal: number; activate: number }
}

/** A host that publishes the chat's tab only once the Nth inventory read has run. */
function hostPublishingOnRefresh(publishOn: number): DepsProbe {
  let published = false
  const counts = { refresh: 0, reveal: 0, activate: 0 }
  const deps: StructuredSessionOpenDeps = {
    locate: async () => ({ location: { kind: 'chat', sessionId: SESSION, worktreeId: WORKTREE } }),
    tabs: () => (published ? [TAB] : []),
    refresh: async () => {
      counts.refresh += 1
      if (counts.refresh >= publishOn) {
        published = true
      }
    },
    activate: async () => {
      counts.activate += 1
      return published
    },
    reveal: async () => {
      counts.reveal += 1
      return { sessionId: SESSION, worktreeId: WORKTREE }
    }
  }
  return { deps, counts }
}

function historySource() {
  return {
    kind: 'history' as const,
    structuredSession: { sessionId: SESSION, workspaceId: WORKTREE }
  }
}

describe('openStructuredAgentSession revealed-tab polling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens when the tab is published one refresh after the reveal', async () => {
    vi.useFakeTimers()
    const { deps } = hostPublishingOnRefresh(3)
    const opened = openStructuredAgentSession(historySource(), deps)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await opened).toMatchObject({ kind: 'opened', tab: TAB })
  })

  it('reports the tab as never appeared after bounded polling without revealing again', async () => {
    vi.useFakeTimers()
    const { deps, counts } = hostPublishingOnRefresh(Number.POSITIVE_INFINITY)
    const opened: Promise<StructuredSessionOpenResult> = openStructuredAgentSession(
      historySource(),
      deps
    )
    await vi.advanceTimersByTimeAsync(2_500)
    expect(await opened).toEqual({
      kind: 'failed',
      failure: {
        reason: 'unreachable',
        beforeEffects: false,
        detail: 'The chat tab did not appear after it was revealed.'
      }
    })
    expect(counts.reveal).toBe(1)
  })

  it('still opens without the reveal when the tab is already listed', async () => {
    const { deps, counts } = hostPublishingOnRefresh(1)
    const result = await openStructuredAgentSession(historySource(), deps)
    expect(result).toMatchObject({ kind: 'opened', tab: TAB })
    expect(counts.reveal).toBe(0)
  })
})
