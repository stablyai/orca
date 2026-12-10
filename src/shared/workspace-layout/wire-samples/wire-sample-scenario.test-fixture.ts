// Today's live producers for the wire samples: one session built through real commands, published
// and diffed by today's code. The test compares it to the latest recording; the release lane feeds it
// to the last shipped release's readers.
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { projectSessionTabs } from '../old-client/old-client-session-tabs-projection'
import { BLANK_BROWSER_TAB_STATE } from '../persistence/workspace-layout-beside'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout
} from '../published-layout/workspace-layout-records'
import { workspaceLayoutFromPublished } from '../published-layout/workspace-layout-from-published'

export const WIRE_SAMPLE_WORKSPACE = WS

/**
 * After each frame: the full layout a reader must hold, and that layout as a reader's workspace.
 * Null once the workspace is removed.
 */
export type WireSampleRead = {
  layout: PublishedWorkspaceLayout
  workspace: ReturnType<typeof workspaceLayoutFromPublished>
} | null

function withBindings(
  model: WorkspaceLayoutModel,
  bindings: Record<string, string>
): WorkspaceLayoutModel {
  const ws = model.workspaces[WS]!
  const leaves = { ...ws.leaves }
  for (const [leafId, ptyId] of Object.entries(bindings)) {
    leaves[leafId] = { ...leaves[leafId], ptyId }
  }
  return { ...model, workspaces: { ...model.workspaces, [WS]: { ...ws, leaves } } }
}

/** A desktop session: split terminal, agent, files, browsers and chat across two groups, then closes. */
export function recordWireScenario() {
  const ctx = testContext()
  const applied: LayoutCommand[] = []
  const run = (commands: LayoutCommand[], model?: WorkspaceLayoutModel) => {
    applied.push(...commands)
    return build(ctx, commands, model)
  }
  // Windows propose the ids of tabs they open; main mints the rest.
  const opened = run([
    {
      type: 'createTerminalTab',
      workspace: WS,
      tabId: 'tab-api',
      leafId: '00000000-0000-4000-8000-0000000000a1',
      title: 'api server'
    },
    {
      type: 'createTerminalTab',
      workspace: WS,
      tabId: 'tab-agent',
      leafId: '00000000-0000-4000-8000-0000000000a2',
      creation: { launchAgent: 'claude', startupCwd: '/Users/dev/orca' }
    },
    {
      type: 'openEditorTab',
      workspace: WS,
      tabId: 'tab-readme',
      fileId: '/Users/dev/orca/README.md',
      contentType: 'editor',
      file: {
        filePath: '/Users/dev/orca/README.md',
        relativePath: 'README.md',
        language: 'markdown'
      }
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      tabId: 'tab-browser',
      browserTabId: 'browser-1',
      pageId: 'page-1'
    },
    {
      type: 'openAgentSessionTab',
      workspace: WS,
      tabId: 'tab-chat',
      sessionId: 'session-1',
      agent: 'codex'
    }
  ])
  const left = opened.model.workspaces[WS]!.groups[0]!.id
  const arranged = run(
    [
      {
        type: 'splitPane',
        workspace: WS,
        tabId: 'tab-api',
        leafId: '00000000-0000-4000-8000-0000000000a1',
        direction: 'vertical'
      },
      {
        type: 'renamePane',
        workspace: WS,
        tabId: 'tab-api',
        leafId: '00000000-0000-4000-8000-0000000000a1',
        title: 'logs'
      },
      { type: 'setTabProps', workspace: WS, tabId: 'tab-api', color: '#ff0000', isPinned: true },
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-browser',
        besideGroupId: left,
        direction: 'right'
      }
    ],
    opened.model
  )
  const split = arranged.results[0]!.leafId!
  const right = arranged.results[3]!.groupId!
  const moved = run(
    [{ type: 'moveTab', workspace: WS, tabId: 'tab-chat', toGroupId: right, index: 1 }],
    arranged.model
  ).model
  // Main binds started terminals outside layout.apply.
  const bound = withBindings(moved, {
    '00000000-0000-4000-8000-0000000000a1': 'pty-1',
    [split]: 'pty-2',
    '00000000-0000-4000-8000-0000000000a2': 'pty-3'
  })
  const grown = run(
    [
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'tab-package',
        fileId: '/Users/dev/orca/package.json',
        contentType: 'editor',
        file: {
          filePath: '/Users/dev/orca/package.json',
          relativePath: 'package.json',
          language: 'json'
        }
      },
      {
        type: 'openBrowserTab',
        workspace: WS,
        tabId: 'tab-docs',
        browserTabId: 'browser-2',
        pageId: 'page-2',
        groupId: right
      }
    ],
    bound
  ).model
  const shrunk = run(
    [
      { type: 'closePane', workspace: WS, tabId: 'tab-api', leafId: split },
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-agent'] },
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-readme'] },
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-docs'] }
    ],
    grown
  ).model

  const layouts = [arranged.model, moved, bound, grown, shrunk].map((model) =>
    publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  )
  const read = (layout: PublishedWorkspaceLayout): WireSampleRead => ({
    layout,
    workspace: workspaceLayoutFromPublished(layout)
  })
  const epoch = 'epoch-1'
  const frames: unknown[] = [
    {
      type: 'snapshot',
      subscriptionId: 'layout-inproc-1',
      workspaces: [{ key: WS, layout: layouts[0] }],
      seq: 4,
      epoch
    }
  ]
  const reads: WireSampleRead[] = [read(layouts[0]!)]
  for (let step = 1; step < layouts.length; step++) {
    const change = diffPublishedLayouts(
      WS,
      indexPublishedLayout(layouts[step - 1]!),
      indexPublishedLayout(layouts[step]!),
      layouts[step]!
    )
    frames.push({ type: 'records', epoch, seq: 4 + step, workspaces: change ? [change] : [] })
    reads.push(read(layouts[step]!))
  }
  const last = layouts.at(-1)!
  // An older host's per-workspace events.
  frames.push({ type: 'workspace', key: WS, layout: last, seq: 4 + layouts.length })
  reads.push(read(last))
  frames.push({
    type: 'records',
    epoch,
    seq: 5 + layouts.length,
    workspaces: [{ key: WS, change: 'removed' }]
  })
  reads.push(null)
  frames.push({ type: 'end' })
  reads.push(null)

  const sessionTabs = projectSessionTabs(
    WS,
    grown.workspaces[WS]!,
    {
      activeGroupIdByWorktree: { [WS]: left },
      groups: {
        [WS]: { [left]: { activeTabId: 'tab-api' }, [right]: { activeTabId: 'tab-chat' } }
      },
      panes: {},
      editorDrafts: {}
    },
    {
      tabLabels: {},
      terminalRows: {},
      // Keyed by browser tab id (the tab's entityId), as the projection reads it.
      browserTabs: {
        [WS]: {
          'browser-1': { ...BLANK_BROWSER_TAB_STATE, url: 'https://example.com', title: 'Example' },
          'browser-2': {
            ...BLANK_BROWSER_TAB_STATE,
            url: 'https://docs.example.com',
            title: 'Docs'
          }
        }
      }
    },
    true
  )
  return {
    'layout-apply': applied.map((command) => ({ method: 'layout.apply', params: { command } })),
    'layout-frames': frames,
    'layout-reads': reads,
    'session-tabs': [sessionTabs]
  }
}
