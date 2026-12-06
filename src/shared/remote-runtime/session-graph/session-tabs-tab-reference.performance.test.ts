import { describe, expect, it } from 'vitest'
import {
  createSessionTabsTabDeltaDecoder,
  createSessionTabsTabDeltaEncoder
} from './session-tabs-tab-delta'
import { SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY } from '../protocol/session-tabs-runtime-capabilities'
import type { RuntimeMobileSessionSnapshotTab } from './runtime-mobile-session-tab-contracts'

const CAPABILITY = [SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY]

function tabs(withReferences: boolean, count = 600): RuntimeMobileSessionSnapshotTab[] {
  return Array.from({ length: count }, (_, index) => ({
    type: 'terminal',
    id: `tab-${index}::leaf-${index}`,
    title: `Terminal ${index}`,
    parentTabId: `tab-${index}`,
    leafId: `leaf-${index}`,
    isActive: index === 0,
    ...(withReferences
      ? {
          tabReference: {
            unifiedTabId: `tab-${index}`,
            kind: 'terminal' as const,
            terminalTabId: `tab-${index}`
          }
        }
      : {})
  }))
}

function frame(snapshotVersion: number, rows: RuntimeMobileSessionSnapshotTab[]) {
  return {
    worktree: 'wt',
    publicationEpoch: 'epoch',
    snapshotVersion,
    activeGroupId: 'group',
    activeTabId: rows[0]?.id ?? null,
    activeTabType: 'terminal' as const,
    tabs: rows
  }
}

// Perf contract for PR #58302: tab references must not inflate large incremental session-tab frames.
describe('tab reference incremental frame budget', () => {
  it('adds bounded snapshot bytes and keeps a reference-only update small', () => {
    const baselineEncoder = createSessionTabsTabDeltaEncoder(CAPABILITY)
    const referenceEncoder = createSessionTabsTabDeltaEncoder(CAPABILITY)
    const baselineFull = baselineEncoder.full(frame(1, tabs(false)))
    const referenceFull = referenceEncoder.full(frame(1, tabs(true)))
    const baselineBytes = JSON.stringify(baselineFull).length
    const referenceBytes = JSON.stringify(referenceFull).length
    expect(referenceBytes - baselineBytes).toBeLessThan(80_000)

    baselineEncoder.update(frame(2, tabs(false)))
    const changed = tabs(true)
    changed[300] = {
      ...changed[300]!,
      tabReference: { unifiedTabId: 'tab-300', kind: 'terminal', terminalTabId: 'new-entity' }
    }
    const decoder = createSessionTabsTabDeltaDecoder()
    expect(
      decoder.decode(JSON.parse(JSON.stringify({ type: 'snapshot', ...referenceFull }))).ok
    ).toBe(true)
    const update = referenceEncoder.update(frame(2, changed))
    const decoded = decoder.decode(JSON.parse(JSON.stringify({ type: 'updated', ...update })))
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) {
      throw new Error('decode failed')
    }
    expect('tabsDelta' in update).toBe(true)
    expect(JSON.stringify(update).length).toBeLessThan(4_000)
    const result = decoded.result
    if (
      typeof result !== 'object' ||
      result === null ||
      !('tabs' in result) ||
      !Array.isArray(result.tabs)
    ) {
      throw new Error('decoded frame has no tabs')
    }
    expect(result.tabs[300]?.tabReference).toMatchObject({
      terminalTabId: 'new-entity'
    })
  })
})
