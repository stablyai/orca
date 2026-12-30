import { describe, expect, it } from 'vitest'

import { applyLayoutCommand } from '../workspace-layout-commands'
import type { CommandOf, LayoutCommand } from '../workspace-layout-command-types'
import { build, terminalTab, testContext, WS } from './workspace-layout-command.test-fixture'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import '../persistence/workspace-layout-save'

const context = testContext()

/** Two terminal tabs (the first split in two) and an editor tab, in one group. */
function setup() {
  const ctx = testContext()
  const { model, results } = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    {
      type: 'openEditorTab',
      workspace: WS,
      fileId: '/w/a.ts',
      contentType: 'editor',
      file: { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    }
  ])
  const [first, second, editor] = results
  const split = build(
    ctx,
    [
      {
        type: 'splitPane',
        workspace: WS,
        tabId: first!.tabId!,
        leafId: first!.leafId!,
        direction: 'vertical'
      }
    ],
    model
  )
  return {
    ctx,
    model: split.model,
    tabA: first!.tabId!,
    leafA: first!.leafId!,
    leafA2: split.results[0]!.leafId!,
    tabB: second!.tabId!,
    leafB: second!.leafId!,
    editor: editor!.tabId!
  }
}

function refusal(model: WorkspaceLayoutModel, command: LayoutCommand) {
  const result = applyLayoutCommand(model, command, context)
  return result.ok ? 'applied' : result.code
}

const groupOrder = (model: WorkspaceLayoutModel) =>
  model.workspaces[WS]!.groups.map((group) => group.tabOrder)

describe('layout command refusals', () => {
  it('startPane refuses a missing pane and starts a slept one from its record; restartPane refuses a missing one', () => {
    const { model, tabB, leafB } = setup()
    const paneKey = `${tabB}:${leafB}`
    expect(refusal(model, { type: 'startPane', workspace: WS, paneKey: 'nope:x' })).toBe(
      'pane_not_found'
    )
    expect(refusal(model, { type: 'restartPane', workspace: WS, paneKey: 'nope:x' })).toBe(
      'pane_not_found'
    )
    const record = {
      paneKey,
      tabId: tabB,
      worktreeId: WS,
      agent: 'codex' as const,
      providerSession: { key: 'session_id' as const, id: 's' },
      prompt: 'p',
      state: 'done' as const,
      capturedAt: 1,
      updatedAt: 1
    }
    const slept = build(
      testContext(),
      [{ type: 'sleep', workspace: WS, records: [record] }],
      model
    ).model
    // The runtime's start resumes the agent the record names, so a slept pane starts from it.
    expect(
      applyLayoutCommand(slept, { type: 'startPane', workspace: WS, paneKey }, context)
    ).toMatchObject({ ok: true, effects: { startPaneKeys: [paneKey] } })
    // A wake starts the pane and keeps its record; a record-only wake drops it.
    const woken = applyLayoutCommand(slept, { type: 'wake', workspace: WS }, context)
    expect(woken).toMatchObject({
      ok: true,
      result: { woken: [paneKey] },
      effects: { startPaneKeys: [paneKey] }
    })
    expect(woken.ok && woken.model).toEqual(slept)
    const dropped = build(testContext(), [{ type: 'wake', workspace: WS, recordOnly: true }], slept)
    expect(dropped.results[0]!.woken).toEqual([paneKey])
    expect(dropped.model.workspaces[WS]!.leaves?.[leafB]?.sleeping).toBeUndefined()
  })

  it('startPane leaves a live pane with a resume record alone, and starts one restoring from its record', () => {
    const { model, tabB, leafB } = setup()
    const paneKey = `${tabB}:${leafB}`
    const sleeping = {
      agent: 'codex' as const,
      providerSession: { key: 'session_id' as const, id: 's' },
      prompt: 'p',
      state: 'working' as const,
      capturedAt: 1,
      updatedAt: 1,
      origin: 'live' as const
    }
    const withLeaf = (leaf: { ptyId?: string }): WorkspaceLayoutModel => {
      const workspace = model.workspaces[WS]!
      return {
        ...model,
        workspaces: {
          ...model.workspaces,
          [WS]: { ...workspace, leaves: { ...workspace.leaves, [leafB]: { ...leaf, sleeping } } }
        }
      }
    }
    const start = { type: 'startPane', workspace: WS, paneKey } as const
    expect(applyLayoutCommand(withLeaf({ ptyId: 'pty-b' }), start, context)).toMatchObject({
      ok: true,
      effects: { startPaneKeys: [] }
    })
    // Its terminal is gone, or a start status says its binding is what it restores from.
    expect(applyLayoutCommand(withLeaf({}), start, context)).toMatchObject({
      ok: true,
      effects: { startPaneKeys: [paneKey] }
    })
    expect(
      applyLayoutCommand(withLeaf({ ptyId: 'pty-b' }), start, {
        ...context,
        isBindingLive: (key) => key !== paneKey
      })
    ).toMatchObject({ ok: true, effects: { startPaneKeys: [paneKey] } })
  })

  it('startPane runs a consumed start again only from a resume record', () => {
    const { model, tabB, leafB } = setup()
    const paneKey = `${tabB}:${leafB}`
    const workspace = model.workspaces[WS]!
    const exited: WorkspaceLayoutModel = {
      ...model,
      workspaces: {
        ...model.workspaces,
        [WS]: { ...workspace, leaves: { ...workspace.leaves, [leafB]: { ptyId: 'pty-gone' } } }
      }
    }
    const start = { type: 'startPane', workspace: WS, paneKey } as const
    const consumed = {
      ...context,
      isBindingLive: () => false,
      isStartConsumed: (key: string) => key === paneKey
    }
    // A view's miss never runs a settled start's startup from tab facts again, and hears it exited.
    expect(applyLayoutCommand(exited, start, consumed)).toMatchObject({
      ok: true,
      result: { exited: true },
      effects: { startPaneKeys: [] }
    })
    // A live binding is attached as it is, whatever its start's history.
    const live = applyLayoutCommand(exited, start, { ...consumed, isBindingLive: () => true })
    expect(live).toMatchObject({ ok: true, effects: { startPaneKeys: [] } })
    expect(live.ok && live.result).toEqual({})
    expect(
      applyLayoutCommand(exited, start, { ...consumed, isStartConsumed: () => false })
    ).toMatchObject({ ok: true, effects: { startPaneKeys: [paneKey] } })
    const slept = build(
      testContext(),
      [
        {
          type: 'sleep',
          workspace: WS,
          records: [
            {
              paneKey,
              tabId: tabB,
              worktreeId: WS,
              agent: 'codex' as const,
              providerSession: { key: 'session_id' as const, id: 's' },
              prompt: 'p',
              state: 'done' as const,
              capturedAt: 1,
              updatedAt: 1
            }
          ]
        }
      ],
      exited
    ).model
    expect(applyLayoutCommand(slept, start, consumed)).toMatchObject({
      ok: true,
      effects: { startPaneKeys: [paneKey] }
    })
  })

  it('startPane replaces an empty shell a hibernated agent left, as a restart does', () => {
    const { model, tabB, leafB } = setup()
    const paneKey = `${tabB}:${leafB}`
    const workspace = model.workspaces[WS]!
    const bound: WorkspaceLayoutModel = {
      ...model,
      workspaces: {
        ...model.workspaces,
        [WS]: { ...workspace, leaves: { ...workspace.leaves, [leafB]: { ptyId: 'pty-b' } } }
      }
    }
    const start = { type: 'startPane', workspace: WS, paneKey } as const

    const applied = applyLayoutCommand(bound, start, {
      ...context,
      retiresBinding: (key, ptyId) => key === paneKey && ptyId === 'pty-b'
    })

    expect(applied).toMatchObject({
      ok: true,
      effects: { stopPtyIds: ['pty-b'], startPaneKeys: [paneKey] }
    })
    expect(applied.ok && applied.model.workspaces[WS]!.leaves?.[leafB]?.ptyId).toBeUndefined()
  })

  it('a record-only sleep and wake change the resume record and stop or start nothing', () => {
    const { model, tabB, leafB } = setup()
    const paneKey = `${tabB}:${leafB}`
    const workspace = model.workspaces[WS]!
    const bound: WorkspaceLayoutModel = {
      ...model,
      workspaces: {
        ...model.workspaces,
        [WS]: { ...workspace, leaves: { ...workspace.leaves, [leafB]: { ptyId: 'pty-b' } } }
      }
    }
    const record = {
      paneKey,
      tabId: tabB,
      worktreeId: WS,
      agent: 'codex' as const,
      providerSession: { key: 'session_id' as const, id: 's' },
      prompt: 'p',
      state: 'working' as const,
      capturedAt: 1,
      updatedAt: 1,
      origin: 'live' as const
    }
    const sleep: CommandOf<'sleep'> = {
      type: 'sleep',
      workspace: WS,
      paneKeys: [paneKey],
      records: [record]
    }
    expect(applyLayoutCommand(bound, sleep, context)).toMatchObject({
      effects: { stopPtyIds: ['pty-b'] }
    })

    const recorded = applyLayoutCommand(bound, { ...sleep, recordOnly: true }, context)
    expect(recorded).toMatchObject({ ok: true, effects: { stopPtyIds: [] } })
    const recordedModel = recorded.ok ? recorded.model : bound
    // A running agent's capture is its resume record, not a sleep.
    expect(recordedModel.workspaces[WS]!.leaves![leafB]).toEqual({
      ptyId: 'pty-b',
      resume: {
        agent: 'codex',
        providerSession: { key: 'session_id', id: 's' },
        prompt: 'p',
        state: 'working',
        capturedAt: 1,
        updatedAt: 1,
        origin: 'live'
      }
    })
    const cleared = applyLayoutCommand(
      recordedModel,
      { type: 'wake', workspace: WS, paneKeys: [paneKey], recordOnly: true },
      context
    )
    expect(cleared).toMatchObject({
      ok: true,
      result: { woken: [paneKey] },
      effects: { startPaneKeys: [] }
    })
    expect(cleared.ok && cleared.model.workspaces[WS]!.leaves![leafB]).toEqual({ ptyId: 'pty-b' })
  })
})

describe('custom terminal agent pane moves', () => {
  it('carries customTerminalAgentId and terminal viewMode into detached and moved-to tabs', () => {
    const ctx = testContext()
    const { model, results } = build(ctx, [
      {
        type: 'createTerminalTab',
        workspace: WS,
        creation: { customTerminalAgentId: 'custom-terminal:alpha' }
      },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const tabA = results[0]!.tabId!
    const leafA = results[0]!.leafId!
    const tabB = results[1]!.tabId!
    const leafB = results[1]!.leafId!
    const split = build(
      ctx,
      [{ type: 'splitPane', workspace: WS, tabId: tabA, leafId: leafA, direction: 'vertical' }],
      model
    )
    const movedLeaf = split.results[0]!.leafId!

    const detached = applyLayoutCommand(
      split.model,
      { type: 'movePaneToNewTab', workspace: WS, tabId: tabA, leafId: movedLeaf },
      ctx
    )
    if (!detached.ok || !detached.result.tabId) {
      throw new Error('expected movePaneToNewTab to succeed')
    }
    const detachedTab = terminalTab(detached.model, detached.result.tabId)
    expect(detachedTab.terminal.customTerminalAgentId).toBe('custom-terminal:alpha')
    expect(detachedTab.viewMode).toBe('terminal')

    const ws = detached.model.workspaces[WS]!
    const withPty: WorkspaceLayoutModel = {
      ...detached.model,
      workspaces: {
        ...detached.model.workspaces,
        [WS]: {
          ...ws,
          leaves: {
            ...ws.leaves,
            [movedLeaf]: { ...ws.leaves?.[movedLeaf], ptyId: 'pty-custom' }
          }
        }
      }
    }
    const joined = applyLayoutCommand(
      withPty,
      {
        type: 'movePaneToTab',
        workspace: WS,
        tabId: detached.result.tabId,
        targetTabId: tabB,
        leafId: movedLeaf,
        targetLeafId: leafB,
        side: 'right',
        expectedPtyId: 'pty-custom'
      },
      { ...ctx, isBindingLive: () => true }
    )
    if (!joined.ok) {
      throw new Error(`expected movePaneToTab to succeed, got ${joined.code}`)
    }
    const joinedTab = terminalTab(joined.model, tabB)
    expect(joinedTab.terminal.customTerminalAgentId).toBe('custom-terminal:alpha')
    expect(joinedTab.viewMode).toBe('terminal')
  })
})

describe('custom terminal agent chat-pane move guard', () => {
  it('keeps target custom tab in terminal view when a chat pane moves into it', () => {
    const ctx = testContext()
    const { model, results } = build(ctx, [
      {
        type: 'createTerminalTab',
        workspace: WS,
        creation: { customTerminalAgentId: 'custom-terminal:alpha' }
      },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const targetTab = results[0]!.tabId!
    const targetLeafId = results[0]!.leafId!
    const sourceTab = results[1]!.tabId!
    const chatLeaf = results[1]!.leafId!
    const withChat = build(
      ctx,
      [{ type: 'setChatPane', workspace: WS, tabId: sourceTab, leafId: chatLeaf }],
      model
    ).model
    const ws = withChat.workspaces[WS]!
    const seeded: WorkspaceLayoutModel = {
      ...withChat,
      workspaces: {
        ...withChat.workspaces,
        [WS]: {
          ...ws,
          tabs: ws.tabs.map((t) =>
            t.entityId === sourceTab ? { ...t, viewMode: 'chat' as const } : t
          ),
          leaves: {
            ...ws.leaves,
            [chatLeaf]: { ...ws.leaves?.[chatLeaf], ptyId: 'pty-chat' }
          }
        }
      }
    }
    const res = applyLayoutCommand(
      seeded,
      {
        type: 'movePaneToTab',
        workspace: WS,
        tabId: sourceTab,
        targetTabId: targetTab,
        leafId: chatLeaf,
        targetLeafId,
        side: 'right',
        expectedPtyId: 'pty-chat'
      },
      { ...ctx, isBindingLive: () => true }
    )
    if (!res.ok) {
      throw new Error(`expected chat pane move to succeed, got ${res.code}`)
    }
    const movedTarget = terminalTab(res.model, targetTab)
    expect(movedTarget.terminal.customTerminalAgentId).toBe('custom-terminal:alpha')
    expect(movedTarget.viewMode).toBe('terminal')
  })
})

describe('closeTabs', () => {
  it('refuses an editor tab with an unsaved draft unless forced, and closes the rest in one apply', () => {
    const { model, editor, tabA, ctx } = setup()
    const result = applyLayoutCommand(
      model,
      { type: 'closeTabs', workspace: WS, tabIds: [editor, tabA, 'gone'], dirtyTabIds: [editor] },
      ctx
    )
    expect(result).toMatchObject({
      ok: true,
      result: {
        closed: [tabA, 'gone'],
        refused: [{ tabId: editor, code: 'editor_tab_has_unsaved_draft' }]
      }
    })
    if (result.ok) {
      expect(result.effects.stopPtyIds).toEqual([])
      expect(groupOrder(result.model)).toEqual([[expect.any(String), editor]])
    }
  })
})
