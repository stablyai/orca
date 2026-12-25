import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import { loadWorkspaceLayout } from './persistence/workspace-layout-load'
import { checkWorkspaceLayoutModelRules } from './invariants/workspace-layout-model-rules'
import { checkWorkspaceLayoutRules } from './invariants/workspace-layout-rules'
import { saveWorkspaceLayout } from './persistence/workspace-layout-save'
import { editorFileKey } from './editor-tabs/workspace-layout-editor-tab-file'
import {
  localDesktopSession,
  WORKSPACE_LAYOUT_PROFILES
} from './persistence/workspace-layout-profile.test-fixture'
import { leaf } from './persistence/workspace-layout-session.test-fixture'
import { asLoaded, build, testContext, WS } from './commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from './published-layout/workspace-layout-published'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import type { WorkspaceLayoutModel } from './workspace-layout-model'

/** What reaches disk: the profile documents are JSON, so an undefined field is a missing one. */
const onDisk = (session: WorkspaceSessionState): unknown => JSON.parse(JSON.stringify(session))

function mintLeafIds(): () => string {
  let next = 0
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`
}

function mintIds(): () => string {
  let next = 0
  return () => `minted-${++next}`
}

function roundTrip(hostId: ExecutionHostId, session: WorkspaceSessionState) {
  const loaded = loadWorkspaceLayout(hostId, session, {
    mintId: mintIds(),
    mintLeafId: mintLeafIds()
  })
  return { loaded, saved: saveWorkspaceLayout(loaded) }
}

const PROFILES = WORKSPACE_LAYOUT_PROFILES.map(
  (profile) => [profile.name, profile.hostId, profile.build] as const
)

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

describe('workspace layout Loader and Serializer', () => {
  it.each(PROFILES)(
    '%s: save(load(stored)) writes exactly what was stored',
    (_name, hostId, build) => {
      const stored = deepFreeze(build())
      const before = structuredClone(stored)
      const { loaded, saved } = roundTrip(hostId, stored)
      expect(loaded.changes).toEqual([])
      expect(onDisk(saved)).toEqual(onDisk(stored))
      // The Loader never edits the Store's object (enforced by deepFreeze as well).
      expect(stored).toEqual(before)
    }
  )

  it.each(PROFILES)(
    '%s: the model obeys the structural rules the stored partition obeys',
    (_name, hostId, build) => {
      const stored = build()
      const { loaded } = roundTrip(hostId, stored)
      expect(checkWorkspaceLayoutRules([{ hostId, session: stored }])).toEqual([])
      expect(checkWorkspaceLayoutModelRules([loaded.layout])).toEqual([])
    }
  )

  it('keeps a floating tab on the paired server that runs it, in frames and across a restart', () => {
    const { model } = build(testContext(), [
      {
        type: 'createTerminalTab',
        workspace: FLOATING_TERMINAL_WORKTREE_ID,
        creation: { executionHostId: 'runtime:env-1' }
      },
      { type: 'createTerminalTab', workspace: FLOATING_TERMINAL_WORKTREE_ID }
    ])
    const framedHosts = (layout: WorkspaceLayoutModel) =>
      publishWorkspaceLayout(
        layout.workspaces[FLOATING_TERMINAL_WORKTREE_ID]!,
        LOCAL_EXECUTION_HOST_ID
      ).tabs.map((tab) => tab.executionHostId)
    expect(framedHosts(model)).toEqual(['runtime:env-1', 'local'])
    const { loaded } = roundTrip(LOCAL_EXECUTION_HOST_ID, saveWorkspaceLayout(asLoaded(model)))
    expect(framedHosts(loaded.layout)).toEqual(['runtime:env-1', 'local'])
    // Loading keeps a tab's own host in the floating workspace only, so main refuses it anywhere else.
    expect(() =>
      build(testContext(), [
        { type: 'createTerminalTab', workspace: WS, creation: { executionHostId: 'runtime:env-1' } }
      ])
    ).toThrow('invalid_params')
  })

  it('keeps one record per tab and per-view state out of the model', () => {
    const { loaded } = roundTrip(LOCAL_EXECUTION_HOST_ID, localDesktopSession())
    const layoutJson = JSON.stringify(loaded.layout)
    for (const perView of [
      'activeTabId',
      'recentTabIds',
      'activeLeafId',
      'expandedLeafId',
      'lastFocusedAt',
      'dirtyDraftContent',
      'sortOrder'
    ]) {
      expect(layoutJson).not.toContain(`"${perView}"`)
    }
    const workspace = loaded.layout.workspaces['repo-1::/Users/dev/orca']!
    expect(workspace.tabs.map((tab) => [tab.id, tab.kind])).toEqual([
      ['tab-shell', 'terminal'],
      ['tab-agent', 'terminal'],
      ['editor:src/app.ts', 'editor'],
      ['browser-1', 'browser'],
      ['agent-session-1', 'agent-session'],
      ['tab-unbound', 'terminal']
    ])
    // tab-agent's terminal id is term-agent: its pane's data is keyed by leaf alone, and the
    // round trip above saved its pane records under the terminal id.
    expect(workspace.leaves?.[leaf(3)]).toMatchObject({
      incarnationId: 'inc-3',
      // The fixture's record is a quit capture: a running agent's resume record, not a sleep.
      resume: { agent: 'claude' }
    })
    expect(workspace.groups.map((group) => group.tabOrder)).toEqual([
      ['tab-shell', 'tab-agent', 'editor:src/app.ts'],
      ['browser-1', 'agent-session-1', 'tab-unbound']
    ])
    expect(loaded.desktopView.groups['repo-1::/Users/dev/orca']!['group-a']).toEqual({
      activeTabId: 'tab-agent',
      recentTabIds: ['tab-shell', 'tab-agent']
    })
    // Keyed as editorFileKey keys it: a layout-owner build keys by owned file id.
    expect(loaded.desktopView.editorDrafts['repo-1::/Users/dev/orca']).toEqual({
      [editorFileKey({ filePath: '/Users/dev/orca/src/app.ts' })]: {
        dirtyDraftContent: 'export {}\n',
        lastKnownDiskSignature: 'sig-1'
      }
    })
  })
})
