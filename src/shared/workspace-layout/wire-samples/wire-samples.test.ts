import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../workspace-layout-command-types'
import { projectSessionTabs } from '../old-client/old-client-session-tabs-projection'
import { BLANK_BROWSER_TAB_STATE } from '../persistence/workspace-layout-beside'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout
} from '../published-layout/workspace-layout-records'
import { readWorkspaceLayoutStreamFrame } from '../published-layout/workspace-layout-stream-frames'
import { workspaceLayoutFromPublished } from '../published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'

// Append-only: record a new directory when the wire changes; never edit a recorded one (README.md).
const RECORDING = 'after-v1.4.280'
const SAMPLES_DIR = join(__dirname, 'samples')

/** One desktop session: split terminal, agent tab, file, browser and chat across two groups. */
function scenario() {
  const ctx = testContext()
  const applied: LayoutCommand[] = []
  const run = (commands: LayoutCommand[], model?: ReturnType<typeof build>['model']) => {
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
  const [api, , , browser, chat] = opened.results
  const left = opened.model.workspaces[WS]!.groups[0]!.id
  const arranged = run(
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
    opened.model
  )
  const right = arranged.results[3]!.groupId!
  const moved = run(
    [{ type: 'moveTab', workspace: WS, tabId: chat!.tabId!, toGroupId: right, index: 1 }],
    arranged.model
  )
  const before = publishWorkspaceLayout(arranged.model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  const after = publishWorkspaceLayout(moved.model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  const change = diffPublishedLayouts(
    WS,
    indexPublishedLayout(before),
    indexPublishedLayout(after),
    after
  )
  const epoch = 'epoch-1'
  const frames = [
    {
      type: 'snapshot',
      subscriptionId: 'layout-inproc-1',
      workspaces: [{ key: WS, layout: before }],
      seq: 4,
      epoch
    },
    { type: 'records', epoch, seq: 5, workspaces: [change] },
    // An older host's per-workspace events.
    { type: 'workspace', key: WS, layout: after, seq: 6 },
    { type: 'records', epoch, seq: 7, workspaces: [{ key: WS, change: 'removed' }] },
    { type: 'end' }
  ]
  const sessionTabs = projectSessionTabs(
    WS,
    moved.model.workspaces[WS]!,
    {
      activeGroupIdByWorktree: { [WS]: left },
      groups: {
        [WS]: { [left]: { activeTabId: api!.tabId! }, [right]: { activeTabId: chat!.tabId! } }
      },
      panes: {},
      editorDrafts: {}
    },
    {
      tabLabels: {},
      terminalRows: {},
      browserTabs: {
        [WS]: {
          [browser!.tabId!]: {
            ...BLANK_BROWSER_TAB_STATE,
            url: 'https://example.com',
            title: 'Example'
          }
        }
      }
    },
    true
  )
  return {
    'layout-apply': applied.map((command) => ({ method: 'layout.apply', params: { command } })),
    'layout-frames': frames,
    'session-tabs': [sessionTabs]
  }
}

/** Only the fields the checks below read; each check hands the whole sample to today's reader. */
type Recording = {
  'layout-apply': { params: unknown }[]
  'layout-frames': { type: string }[]
  'session-tabs': { tabGroups?: { id: string }[] }[]
}

/** Main mints group ids its own way per build; old clients only echo them, so compare by position. */
function withPlacedGroupIds(snapshot: Recording['session-tabs'][number]): unknown {
  let json = JSON.stringify(snapshot)
  snapshot.tabGroups?.forEach((group, index) => {
    json = json.replaceAll(JSON.stringify(group.id), JSON.stringify(`group-${index}`))
  })
  return JSON.parse(json)
}

function recordings(): { name: string; samples: Recording }[] {
  return readdirSync(SAMPLES_DIR).map((name) => {
    const read = (kind: keyof Recording) =>
      JSON.parse(readFileSync(join(SAMPLES_DIR, name, `${kind}.json`), 'utf8'))
    return {
      name,
      samples: {
        'layout-apply': read('layout-apply'),
        'layout-frames': read('layout-frames'),
        'session-tabs': read('session-tabs')
      }
    }
  })
}

// ORCA_RECORD_WIRE_SAMPLES=1 writes RECORDING; it refuses to touch a directory that exists.
if (process.env.ORCA_RECORD_WIRE_SAMPLES === '1') {
  const dir = join(SAMPLES_DIR, RECORDING)
  mkdirSync(dir, { recursive: false })
  for (const [kind, samples] of Object.entries(scenario())) {
    writeFileSync(join(dir, `${kind}.json`), `${JSON.stringify(samples, null, 2)}\n`)
  }
}

describe.each(recordings())('wire samples $name', ({ samples }) => {
  it('every layout.apply request parses', () => {
    for (const request of samples['layout-apply']) {
      expect(LayoutApplyParams.safeParse(request.params).success, JSON.stringify(request)).toBe(
        true
      )
    }
  })

  it('the layout frame stream reads and folds into a layout', () => {
    let layout: PublishedWorkspaceLayout | undefined
    for (const raw of samples['layout-frames']) {
      const frame = readWorkspaceLayoutStreamFrame(raw)
      expect(frame?.type, JSON.stringify(raw)).toBe(raw.type)
      if (frame?.type === 'snapshot') {
        layout = frame.workspaces.find((entry) => entry.key === WS)?.layout
      } else if (frame?.type === 'records') {
        for (const change of frame.workspaces) {
          layout = applyWorkspaceLayoutRecordChange(layout, change)
        }
      } else if (frame?.type === 'workspace') {
        // The recorded diff must rebuild the full layout the same session publishes.
        expect(layout).toEqual(frame.layout)
        layout = frame.layout
      }
      if (layout) {
        expect(workspaceLayoutFromPublished(layout).worktreeId).toBe(layout.worktreeId)
      }
    }
  })

  // Old phones and desktops read session.tabs: today's rows must still carry every recorded field.
  it("today's session.tabs rows keep every recorded field", () => {
    const today = scenario()['session-tabs']
    expect(today.map(withPlacedGroupIds)).toMatchObject(
      samples['session-tabs'].map(withPlacedGroupIds)
    )
  })
})
