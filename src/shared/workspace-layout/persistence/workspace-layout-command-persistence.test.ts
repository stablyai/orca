// Verify disk effects: legacy row ownership/revision, distinct tab/terminal IDs and dirty-draft skips on preview replacement.

import { describe, expect, it } from 'vitest'
import '../../execution-host/execution-host'
import { applyLayoutCommand } from '../workspace-layout-commands'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import './workspace-layout-load'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import './workspace-layout-profile.test-fixture'
import './workspace-layout-save'
import './workspace-layout-session.test-fixture'

describe('preview replacement', () => {
  it('skips a preview with an unsaved draft and replaces the next one, so previews do not pile up', () => {
    const context = testContext()
    const open = (fileId: string, dirtyTabIds?: string[]) => ({
      type: 'openEditorTab' as const,
      workspace: WS,
      fileId,
      contentType: 'editor' as const,
      preview: true,
      ...(dirtyTabIds ? { dirtyTabIds } : {})
    })
    const first = build(context, [open('/w/a.ts')])
    const dirtyId = first.results[0]!.tabId!
    const beside = applyLayoutCommand(first.model, open('/w/b.ts', [dirtyId]), context)
    expect(beside.ok && beside.result.refused).toEqual([])
    const entities = (model: WorkspaceLayoutModel) =>
      model.workspaces[WS]!.tabs.map((tab) => tab.entityId)
    expect(beside.ok && entities(beside.model)).toEqual(['/w/a.ts', '/w/b.ts'])
    // Its promotion still refused: the next open replaces the clean preview, not the draft.
    const next = build(
      context,
      [open('/w/c.ts', [dirtyId])],
      beside.ok ? beside.model : first.model
    )
    expect(entities(next.model)).toEqual(['/w/a.ts', '/w/c.ts'])
    const clean = build(context, [open('/w/b.ts')], first.model)
    expect(entities(clean.model)).toEqual(['/w/b.ts'])
  })
})
