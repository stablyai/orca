// Verify disk effects: legacy row ownership/revision, distinct tab/terminal IDs and dirty-draft skips on preview replacement.

import { describe, expect, it } from 'vitest'
import '../../execution-host/execution-host'
import { applyLayoutCommand } from '../workspace-layout-commands'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import './workspace-layout-load'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import './workspace-layout-profile.test-fixture'
import './workspace-layout-save'
import './workspace-layout-session.test-fixture'

describe('the legacy persistence record through commands', () => {
  it('advances the revision only for commands that change terminal panes', () => {
    const context = testContext()
    const { model, results } = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const revision = (next: WorkspaceLayoutModel) => next.legacy.topologyRevisionByRepoId
    expect(revision(model)).toEqual({ 'repo-1': 2 })
    const group = model.workspaces[WS]!.groups[0]!.id
    const tabId = results[0]!.tabId!
    const moved = build(
      context,
      [{ type: 'moveTab', workspace: WS, tabId, toGroupId: group, index: 1 }],
      model
    )
    expect(revision(moved.model)).toEqual({ 'repo-1': 2 })
    const leafId = results[0]!.leafId!
    const split = build(
      context,
      [{ type: 'splitPane', workspace: WS, tabId, leafId, direction: 'vertical' }],
      model
    )
    expect(revision(split.model)).toEqual({ 'repo-1': 3 })
  })
})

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
  it('keeps a draft-holding preview the window names over the wire', () => {
    const context = testContext()
    const first = build(context, [
      {
        type: 'openEditorTab',
        workspace: WS,
        fileId: '/w/a.ts',
        contentType: 'editor',
        preview: true
      }
    ])
    const dirtyId = first.results[0]!.tabId!
    const params = LayoutApplyParams.parse({
      command: {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'tab-b',
        fileId: '/w/b.ts',
        contentType: 'editor',
        preview: true,
        dirtyTabIds: [dirtyId]
      }
    })
    const { command } = params
    if (command.type !== 'openEditorTab') {
      throw new Error('expected an openEditorTab')
    }
    const applied = applyLayoutCommand(first.model, command, context)
    expect(applied.ok && applied.model.workspaces[WS]!.tabs.map((tab) => tab.entityId)).toEqual([
      '/w/a.ts',
      '/w/b.ts'
    ])
  })
})
