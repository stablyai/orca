import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../remote-runtime/session-graph/runtime-session-contracts'
import { resolveSessionTabRow } from './old-client-session-tab-rows'
import {
  projectSessionTabs,
  type SessionTabsFacts,
  type SessionTabsView
} from './old-client-session-tabs-projection'
import { BLANK_BROWSER_TAB_STATE } from '../persistence/workspace-layout-beside'
import { editorFileKey } from '../editor-tabs/workspace-layout-editor-tab-file'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

vi.mock('../layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

/**
 * A workspace as a desktop leaves it: a renamed terminal tab split in two (one pane titled, both
 * bound), an agent terminal, a markdown file, a browser tab and a chat, with the chat and the
 * browser in a second group to the right.
 */
function workspace() {
  const ctx = testContext()
  const { model, results } = build(ctx, [
    { type: 'createTerminalTab', workspace: WS, title: 'api server' },
    {
      type: 'createTerminalTab',
      workspace: WS,
      creation: { launchAgent: 'claude', startupCwd: '/Users/dev/orca' }
    },
    {
      type: 'openEditorTab',
      workspace: WS,
      fileId: '/Users/dev/orca/README.md',
      contentType: 'editor',
      file: {
        filePath: '/Users/dev/orca/README.md',
        relativePath: 'README.md',
        language: 'markdown'
      }
    },
    { type: 'openBrowserTab', workspace: WS },
    { type: 'openAgentSessionTab', workspace: WS, sessionId: 'session-1', agent: 'codex' }
  ])
  const [api, agent, readme, browser, chat] = results
  const left = groupOf(model, api!.tabId!)
  const arranged = build(
    ctx,
    [
      {
        type: 'splitPane',
        workspace: WS,
        tabId: api!.tabId!,
        leafId: api!.leafId!,
        direction: 'vertical'
      },
      {
        type: 'renamePane',
        workspace: WS,
        tabId: api!.tabId!,
        leafId: api!.leafId!,
        title: 'logs'
      },
      { type: 'setTabProps', workspace: WS, tabId: api!.tabId!, color: '#ff0000', isPinned: true },
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: browser!.tabId!,
        besideGroupId: left,
        direction: 'right'
      }
    ],
    model
  )
  const apiSplit = arranged.results[0]!.leafId!
  const right = arranged.results[3]!.groupId!
  const moved = build(
    ctx,
    [{ type: 'moveTab', workspace: WS, tabId: chat!.tabId!, toGroupId: right, index: 1 }],
    arranged.model
  ).model
  const ws = moved.workspaces[WS]!
  const bound: WorkspaceLayoutModel = {
    ...moved,
    workspaces: {
      [WS]: {
        ...ws,
        leaves: {
          ...ws.leaves,
          [api!.leafId!]: { ...ws.leaves?.[api!.leafId!], ptyId: 'pty-1', incarnationId: 'inc-1' },
          [apiSplit]: { ptyId: 'pty-2' }
        }
      }
    }
  }
  return { model: bound, api, apiSplit, agent, readme, browser, chat, left, right }
}

function groupOf(model: WorkspaceLayoutModel, tabId: string): string {
  return model.workspaces[WS]!.groups.find((group) => group.tabOrder.includes(tabId))!.id
}

function views(fields: Partial<SessionTabsView> = {}): SessionTabsView {
  return { groups: {}, panes: {}, editorDrafts: {}, ...fields }
}

const noFacts: SessionTabsFacts = { tabLabels: {}, terminalRows: {}, browserTabs: {} }

describe('projectSessionTabs', () => {
  it("projects the model into today's snapshot rows, groups and selection", () => {
    const { model, api, apiSplit, agent, readme, browser, chat, left, right } = workspace()
    const apiTab = api!.tabId!
    const view = views({
      activeGroupIdByWorktree: { [WS]: left },
      groups: {
        [WS]: {
          [left]: { activeTabId: apiTab, recentTabIds: [agent!.tabId!, apiTab, 'gone'] },
          [right]: { activeTabId: chat!.tabId! }
        }
      },
      panes: { [apiTab]: { activeLeafId: apiSplit, expandedLeafId: null } },
      // Keyed as editorFileKey keys it (an owned id in a layout-owner build), as the Loader does.
      editorDrafts: {
        [WS]: {
          [editorFileKey({ filePath: '/Users/dev/orca/README.md' })]: {
            dirtyDraftContent: '# draft'
          }
        }
      }
    })
    const facts: SessionTabsFacts = {
      tabLabels: {},
      terminalRows: { [agent!.tabId!]: { title: 'Claude Code' } },
      browserTabs: {
        [WS]: {
          [browser!.tabId!]: {
            ...BLANK_BROWSER_TAB_STATE,
            activePageId: 'page-live',
            url: 'https://example.com',
            title: 'Example'
          }
        }
      }
    }
    const parentLayout = {
      root: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', leafId: api!.leafId! },
        second: { type: 'leaf', leafId: apiSplit }
      },
      activeLeafId: apiSplit,
      expandedLeafId: null,
      ptyIdsByLeafId: { [api!.leafId!]: 'pty-1', [apiSplit]: 'pty-2' },
      titlesByLeafId: { [api!.leafId!]: 'logs' }
    } as const
    const expected: Omit<RuntimeMobileSessionTabsSnapshot, 'publicationEpoch' | 'snapshotVersion'> =
      {
        worktree: WS,
        activeGroupId: left,
        activeTabId: `${apiTab}::${apiSplit}`,
        activeTabType: 'terminal',
        tabGroups: [
          {
            id: left,
            activeTabId: apiTab,
            tabOrder: [apiTab, agent!.tabId!, readme!.tabId!],
            recentTabIds: [agent!.tabId!, apiTab]
          },
          {
            id: right,
            activeTabId: 'agent-session:session-1',
            tabOrder: [browser!.tabId!, 'agent-session:session-1'],
            recentTabIds: []
          }
        ],
        tabGroupLayout: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: left },
          second: { type: 'leaf', groupId: right }
        },
        tabs: [
          {
            type: 'terminal',
            id: `${apiTab}::${api!.leafId!}`,
            title: 'logs',
            customTitle: 'api server',
            parentTabId: apiTab,
            tabReference: { unifiedTabId: apiTab, kind: 'terminal', terminalTabId: apiTab },
            leafId: api!.leafId!,
            ptyId: 'pty-1',
            incarnationId: 'inc-1',
            parentLayout,
            color: '#ff0000',
            isPinned: true,
            isActive: false
          },
          {
            type: 'terminal',
            id: `${apiTab}::${apiSplit}`,
            title: 'Terminal',
            customTitle: 'api server',
            parentTabId: apiTab,
            tabReference: { unifiedTabId: apiTab, kind: 'terminal', terminalTabId: apiTab },
            leafId: apiSplit,
            ptyId: 'pty-2',
            parentLayout,
            color: '#ff0000',
            isPinned: true,
            isActive: true
          },
          {
            type: 'terminal',
            id: `${agent!.tabId!}::${agent!.leafId!}`,
            title: 'Claude Code',
            customTitle: null,
            parentTabId: agent!.tabId!,
            tabReference: {
              unifiedTabId: agent!.tabId!,
              kind: 'terminal',
              terminalTabId: agent!.tabId!
            },
            leafId: agent!.leafId!,
            launchAgent: 'claude',
            startupCwd: '/Users/dev/orca',
            parentLayout: {
              root: { type: 'leaf', leafId: agent!.leafId! },
              activeLeafId: agent!.leafId!,
              expandedLeafId: null
            },
            isActive: false
          },
          {
            type: 'markdown',
            id: readme!.tabId!,
            tabReference: {
              unifiedTabId: readme!.tabId!,
              kind: 'editor',
              filePath: '/Users/dev/orca/README.md'
            },
            title: 'README.md',
            filePath: '/Users/dev/orca/README.md',
            relativePath: 'README.md',
            language: 'markdown',
            mode: 'edit',
            isDirty: true,
            isActive: false,
            sourceFileId: '/Users/dev/orca/README.md',
            sourceFilePath: '/Users/dev/orca/README.md',
            sourceRelativePath: 'README.md',
            documentVersion: 'file:/Users/dev/orca/README.md',
            color: null,
            isPinned: false
          },
          {
            type: 'browser',
            id: browser!.tabId!,
            tabReference: { unifiedTabId: browser!.tabId!, kind: 'browser' },
            title: 'Example',
            browserWorkspaceId: browser!.tabId!,
            browserPageId: 'page-live',
            browserProfileId: 'default',
            url: 'https://example.com',
            loading: false,
            canGoBack: false,
            canGoForward: false,
            faviconUrl: null,
            loadError: null,
            color: null,
            isPinned: false,
            isActive: false
          },
          {
            type: 'agent-session',
            id: 'agent-session:session-1',
            tabReference: { unifiedTabId: chat!.tabId!, kind: 'chat', orcaSessionId: 'session-1' },
            tabReferenceSource: 'layout',
            title: 'Codex Chat',
            sessionId: 'session-1',
            agent: 'codex',
            isActive: false
          }
        ]
      }
    expect(projectSessionTabs(WS, model.workspaces[WS]!, view, facts, false)).toEqual(expected)
  })

  it('omits chat references when normal slots for one session are ambiguous', () => {
    const { model, chat } = workspace()
    const layout = model.workspaces[WS]!
    const chatTab = layout.tabs.find((tab) => tab.id === chat!.tabId!)!
    const ambiguous: WorkspaceLayoutModel = {
      ...model,
      workspaces: {
        [WS]: {
          ...layout,
          tabs: [...layout.tabs, { ...chatTab, id: 'chat-second' }],
          groups: layout.groups.map((group) => ({
            ...group,
            tabOrder: group.tabOrder.includes(chatTab.id)
              ? [...group.tabOrder, 'chat-second']
              : group.tabOrder
          }))
        }
      }
    }
    const rows = projectSessionTabs(
      WS,
      ambiguous.workspaces[WS]!,
      views(),
      noFacts,
      false
    ).tabs.filter((tab) => tab.type === 'agent-session')
    expect(rows).toHaveLength(2)
    expect(rows.every((tab) => tab.tabReference === undefined)).toBe(true)
  })

  describe("titles follow today's order", () => {
    function soleTab(fields: { title?: string; paneTitle?: string; live?: string }) {
      const ctx = testContext()
      const created = build(ctx, [
        {
          type: 'createTerminalTab',
          workspace: WS,
          ...(fields.title ? { title: fields.title } : {})
        }
      ])
      const { tabId, leafId } = created.results[0]!
      const model = fields.paneTitle
        ? build(
            ctx,
            [
              {
                type: 'renamePane',
                workspace: WS,
                tabId: tabId!,
                leafId: leafId!,
                title: fields.paneTitle
              }
            ],
            created.model
          ).model
        : created.model
      const facts = fields.live
        ? { ...noFacts, terminalRows: { [tabId!]: { title: fields.live } } }
        : noFacts
      return { model, tabId: tabId!, facts }
    }
    const titleOf = (
      { model, facts }: ReturnType<typeof soleTab>,
      generatedTitlesEnabled = false
    ) =>
      projectSessionTabs(WS, model.workspaces[WS]!, views(), facts, generatedTitlesEnabled).tabs[0]!
        .title

    it('a custom title beats the pane title and the live title (#19582)', () => {
      expect(titleOf(soleTab({ title: 'deploy', paneTitle: 'logs', live: 'zsh' }))).toBe('deploy')
    })

    it('a pane title beats the live title when there is no custom title', () => {
      expect(titleOf(soleTab({ paneTitle: 'logs', live: 'zsh' }))).toBe('logs')
    })

    it('reads generated titles only with the setting on', () => {
      const tab = soleTab({ live: 'zsh' })
      const ws = tab.model.workspaces[WS]!
      const generated = {
        ...tab,
        model: {
          ...tab.model,
          workspaces: {
            [WS]: {
              ...ws,
              tabs: ws.tabs.map((entry) => ({ ...entry, generatedTitle: 'Fix login' }))
            }
          }
        }
      }
      expect(titleOf(generated)).toBe('orca')
      expect(titleOf(generated, true)).toBe('Fix login')
    })

    it('a quick-command label beats the live title', () => {
      const tab = soleTab({ live: 'zsh' })
      const ws = tab.model.workspaces[WS]!
      const labelled = {
        ...tab,
        model: {
          ...tab.model,
          workspaces: {
            [WS]: {
              ...ws,
              tabs: ws.tabs.map((entry) => ({ ...entry, quickCommandLabel: 'Tests' }))
            }
          }
        }
      }
      const row = projectSessionTabs(
        WS,
        labelled.model.workspaces[WS]!,
        views(),
        labelled.facts,
        false
      ).tabs[0]
      expect(row).toMatchObject({ title: 'Tests', quickCommandLabel: 'Tests' })
    })

    it('split panes show their own title or "Terminal", never the tab title', () => {
      const { model, api } = workspace()
      const rows = projectSessionTabs(WS, model.workspaces[WS]!, views(), noFacts, true).tabs
      expect(rows.filter((row) => row.id.startsWith(api!.tabId!)).map((row) => row.title)).toEqual([
        'logs',
        'Terminal'
      ])
    })
  })

  it('shows the first tab when the view selects nothing, and keeps one group without a tree', () => {
    const ctx = testContext()
    const { model, results } = build(ctx, [{ type: 'createTerminalTab', workspace: WS }])
    const projected = projectSessionTabs(WS, model.workspaces[WS]!, views(), noFacts, false)
    expect(projected).toMatchObject({
      activeGroupId: model.workspaces[WS]!.groups[0]!.id,
      activeTabId: `${results[0]!.tabId}::${results[0]!.leafId}`,
      activeTabType: 'terminal'
    })
    expect(projected.tabGroups).toHaveLength(1)
    expect(projected).not.toHaveProperty('tabGroupLayout')
    expect(projected.tabs[0]).toMatchObject({ title: 'orca', isActive: true })
  })

  it('keeps the tab it last showed for a view that never picked one, across a reorder', () => {
    const ctx = testContext()
    const { model, results } = build(ctx, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const [first, second] = results.map((result) => result.tabId!)
    const shown = projectSessionTabs(WS, model.workspaces[WS]!, views(), noFacts, false)
    expect(shown.tabGroups![0]!.activeTabId).toBe(first)
    // A pin moves the second tab to the front; a windowless host's view must not follow it.
    const pinned = build(
      ctx,
      [{ type: 'setTabProps', workspace: WS, tabId: second!, isPinned: true }],
      model
    ).model.workspaces[WS]!
    expect(pinned.groups[0]!.tabOrder[0]).toBe(second)
    const after = projectSessionTabs(WS, pinned, views(), noFacts, false, undefined, shown)
    expect(after.tabGroups![0]!.activeTabId).toBe(first)
    expect(after.activeTabId).toBe(`${first}::${results[0]!.leafId}`)
    // A recorded pick still wins over what was shown.
    const group = pinned.groups[0]!.id
    const picked = views({ groups: { [WS]: { [group]: { activeTabId: second! } } } })
    expect(
      projectSessionTabs(WS, pinned, picked, noFacts, false, undefined, shown).tabGroups![0]!
        .activeTabId
    ).toBe(second)
    // So does the view's own surviving recent tab when its pick was closed.
    const closedPick = views({
      groups: { [WS]: { [group]: { activeTabId: 'closed-tab', recentTabIds: [second!] } } }
    })
    expect(
      projectSessionTabs(WS, pinned, closedPick, noFacts, false, undefined, shown).tabGroups![0]!
        .activeTabId
    ).toBe(second)
  })

  it('names the first group active when the saved one is gone, as a window restores it', () => {
    const { model, left } = workspace()
    const view = views({ activeGroupIdByWorktree: { [WS]: 'group-gone' } })
    expect(projectSessionTabs(WS, model.workspaces[WS]!, view, noFacts, false).activeGroupId).toBe(
      left
    )
  })

  it('round-trips every row id to the tab (and pane) it names', () => {
    const { model, api, apiSplit } = workspace()
    const ws = model.workspaces[WS]!
    for (const row of projectSessionTabs(WS, ws, views(), noFacts, false).tabs) {
      const target = resolveSessionTabRow(ws, row.id)
      expect(target, row.id).not.toBeNull()
      if (row.type === 'terminal') {
        expect(target).toEqual({
          tab: expect.objectContaining({ entityId: row.parentTabId }),
          leafId: row.leafId
        })
      }
    }
    expect(resolveSessionTabRow(ws, `${api!.tabId!}::${apiSplit}`)?.leafId).toBe(apiSplit)
    expect(resolveSessionTabRow(ws, `${api!.tabId!}::not-a-pane`)).toBeNull()
  })

  it('resolves browser tabs by browserWorkspaceId and browserPageId, including client-hosted rows', () => {
    const ctx = testContext()
    const { model } = build(ctx, [
      {
        type: 'openBrowserTab',
        workspace: WS,
        tabId: 'tab-browser',
        browserTabId: 'browser-ws-1',
        pageId: 'browser-page-1',
        clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
      }
    ])
    const ws = model.workspaces[WS]!
    expect(resolveSessionTabRow(ws, 'tab-browser')?.tab.id).toBe('tab-browser')
    expect(resolveSessionTabRow(ws, 'browser-ws-1')?.tab.id).toBe('tab-browser')
    expect(resolveSessionTabRow(ws, 'browser-page-1')?.tab.id).toBe('tab-browser')
    expect(resolveSessionTabRow(ws, 'browser-page-missing')).toBeNull()
  })

  it("lists no row for a desktop-hosted browser tab: that desktop's rows show it", () => {
    const ctx = testContext()
    const { model } = build(ctx, [
      { type: 'openBrowserTab', workspace: WS, pageId: 'server-page' },
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'desktop-page',
        clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
      }
    ])
    const rows = projectSessionTabs(WS, model.workspaces[WS]!, views(), noFacts, false).tabs
    expect(rows.map((row) => row.type === 'browser' && row.browserPageId)).toEqual(['server-page'])
  })

  it("lays a client's reported view over the saved one: selection, recents, focus and its dirty set", () => {
    const { model, api, apiSplit, readme, chat, left, right } = workspace()
    const apiTab = api!.tabId!
    const readmeTab = readme!.tabId!
    const readmeFile = model.workspaces[WS]!.tabs.find((tab) => tab.id === readmeTab)!.entityId
    const saved = views({
      activeGroupIdByWorktree: { [WS]: left },
      groups: { [WS]: { [left]: { activeTabId: apiTab, recentTabIds: [apiTab] } } },
      panes: { [apiTab]: { activeLeafId: apiSplit, expandedLeafId: null } },
      editorDrafts: {
        [WS]: {
          [editorFileKey({ filePath: '/Users/dev/orca/README.md' })]: { dirtyDraftContent: 'x' }
        }
      }
    })
    const projected = projectSessionTabs(WS, model.workspaces[WS]!, saved, noFacts, false, {
      activeGroupId: right,
      activeTabByGroup: { [left]: readmeTab, [right]: chat!.tabId! },
      recentTabsByGroup: { [left]: [readmeTab, apiTab] },
      focusedLeafByTab: { [apiTab]: api!.leafId! },
      expandedLeafByTab: { [apiTab]: api!.leafId! },
      // The window's dirty set has no entry for README: its saved draft no longer counts.
      editorFiles: { [readmeFile]: { isUntitled: true, draftVersion: 'draft:5:abc' } }
    })
    expect(projected.activeGroupId).toBe(right)
    expect(projected.activeTabType).toBe('agent-session')
    const leftGroup = projected.tabGroups!.find((group) => group.id === left)!
    expect(leftGroup.activeTabId).toBe(readmeTab)
    expect(leftGroup.recentTabIds).toEqual([readmeTab, apiTab])
    const readmeRow = projected.tabs.find((row) => row.id === readmeTab)
    expect(readmeRow).toMatchObject({
      type: 'markdown',
      isDirty: false,
      isUntitled: true,
      documentVersion: 'draft:5:abc'
    })
    const apiRow = projected.tabs.find(
      (row) => row.type === 'terminal' && row.parentTabId === apiTab && row.leafId === api!.leafId
    )
    expect(apiRow?.type === 'terminal' && apiRow.parentLayout).toMatchObject({
      activeLeafId: api!.leafId,
      expandedLeafId: api!.leafId
    })
  })
})
