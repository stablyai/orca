import { randomUUID } from 'node:crypto'
import { projectSessionTabs } from '../../workspace-layout/old-client/old-client-session-tabs-projection'
import type { LayoutTerminalTab } from '../../workspace-layout/workspace-layout-model'
import { describe, expect, it } from 'vitest'
import {
  createSessionTabsTabDeltaDecoder,
  createSessionTabsTabDeltaEncoder
} from './session-tabs-tab-delta'
import { SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY } from '../protocol/session-tabs-runtime-capabilities'
import type { RuntimeMobileSessionSnapshotTab } from './runtime-mobile-session-tab-contracts'

const CAPABILITY = [SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY]

function projectedTerminals(count: number) {
  const tabs: LayoutTerminalTab[] = Array.from({ length: count }, () => ({
    kind: 'terminal',
    id: randomUUID(),
    entityId: randomUUID(),
    createdAt: 0,
    color: null,
    customTitle: null,
    terminal: { defaultTitle: 'Terminal' },
    panes: { root: { type: 'leaf', leafId: randomUUID() } }
  }))
  return projectSessionTabs(
    'wt',
    {
      worktreeId: 'wt',
      tabs,
      groups: [{ id: 'group', tabOrder: tabs.map((tab) => tab.id) }]
    },
    { groups: {}, panes: {}, editorDrafts: {} },
    { terminalRows: {}, tabLabels: {}, browserTabs: {} },
    false
  ).tabs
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
    const rows = projectedTerminals(600)
    expect(rows).toHaveLength(600)
    const withoutReferences = rows.map(({ tabReference: _reference, ...row }) => row)
    const baselineFull = baselineEncoder.full(frame(1, withoutReferences))
    const referenceFull = referenceEncoder.full(frame(1, rows))
    const baselineBytes = Buffer.byteLength(JSON.stringify(baselineFull))
    const referenceBytes = Buffer.byteLength(JSON.stringify(referenceFull))
    // Two distinct UUIDs cost 144 bytes per row; allow at most 150, including JSON keys.
    expect(referenceBytes - baselineBytes).toBeLessThanOrEqual(600 * 150)

    const changed = [...rows]
    const replacementId = randomUUID()
    changed[300] = {
      ...changed[300]!,
      tabReference: { ...rows[300]!.tabReference!, unifiedTabId: replacementId }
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
    expect(Buffer.byteLength(JSON.stringify(update))).toBeLessThan(4_000)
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
      unifiedTabId: replacementId
    })
  })
})
