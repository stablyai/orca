// Return terminal process effects separately from bindings/sleeping records; the runtime runs them after replying.

import {
  isPaneSleepRecord,
  type SleepingAgentSessionRecord
} from '../../agent-session/lifecycle/agent-session-resume'
import {
  isAccountOnlyLaunchConfig,
  recordLaunchConfigForStatus
} from '../../agent-session/lifecycle/resume/agent-resume-record-from-status'
import { omitStoredFields } from '../persistence/stored-record-fields'
import {
  applied,
  leafIdsOf,
  locatePane,
  refuse,
  setLeaf,
  type Applied
} from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import {
  paneKeyOf,
  type LayoutLeaf,
  type WorkspaceLayout,
  type WorkspaceLayoutModel
} from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'

function workspacePanes(workspace: WorkspaceLayout): { paneKey: string; leafId: string }[] {
  return workspace.tabs.flatMap((tab) =>
    tab.kind === 'terminal'
      ? leafIdsOf(tab).map((leafId) => ({ paneKey: paneKeyOf(tab.entityId, leafId), leafId }))
      : []
  )
}

function hasResumeRecord(leaf: LayoutLeaf | undefined): boolean {
  return leaf?.sleeping !== undefined || leaf?.resume !== undefined
}

/** Start or restore idempotently from the pane’s retained binding/resume record. Assume bindings live unless runtime evidence says otherwise; only restartPane replaces a live terminal. */
export function startPane(
  model: WorkspaceLayoutModel,
  command: CommandOf<'startPane'>,
  context: LayoutContext
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const pane = locatePane(workspace, command.paneKey)
  if (!pane) {
    return refuse('pane_not_found')
  }
  const leaf = workspace.leaves?.[pane.leafId]
  const held = command.automatic && context.holdsPaneStart?.(command.workspace, pane.tab.entityId)
  if (!held && leaf?.ptyId && context.retiresBinding?.(command.paneKey, leaf.ptyId)) {
    return restartPane(model, { ...command, type: 'restartPane' })
  }
  // A running agent’s resume record does not make a live terminal asleep.
  const live = leaf?.ptyId && (context.isBindingLive?.(command.paneKey, leaf.ptyId) ?? true)
  if (
    live ||
    context.isStarting?.(pane.leafId) ||
    (held && context.hasLiveStart?.(command.paneKey))
  ) {
    return applied(model)
  }
  if (held) {
    return applied(model, { exited: true }, { heldPaneStart: true })
  }
  // A settled start's exited terminal stays exited: a view's miss never runs its startup again.
  if (!hasResumeRecord(leaf) && context.isStartConsumed?.(command.paneKey, leaf?.ptyId) === true) {
    return applied(model, { exited: true })
  }
  return applied(model, {}, { startPaneKeys: [command.paneKey] }, { [pane.leafId]: null })
}

/** Stops then starts in place: the pane keeps its id, its terminal binding is cleared until the new one starts. */
export function restartPane(
  model: WorkspaceLayoutModel,
  command: CommandOf<'restartPane'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const pane = locatePane(workspace, command.paneKey)
  if (!pane) {
    return refuse('pane_not_found')
  }
  const leaf = workspace.leaves?.[pane.leafId] ?? {}
  return applied(
    withWorkspace(
      model,
      command.workspace,
      setLeaf(workspace, pane.leafId, omitStoredFields(leaf, ['ptyId', 'incarnationId']))
    ),
    {},
    { stopPtyIds: leaf.ptyId ? [leaf.ptyId] : [], startPaneKeys: [command.paneKey] },
    { [pane.leafId]: null }
  )
}

/** A window's live copy, sent once the launch ended, of the very report a stopped pane's sleep saved with its settings. */
export function repeatsSleptReport(
  slept: LayoutLeaf['sleeping'],
  ptyId: string | undefined,
  sent: SleepingAgentSessionRecord,
  isBindingLive: LayoutContext['isBindingLive']
): boolean {
  return (
    slept?.restoreOnTabOpenOnly === true &&
    isPaneSleepRecord(slept) &&
    sent.origin === 'live' &&
    (!sent.launchConfig || isAccountOnlyLaunchConfig(sent.launchConfig)) &&
    sent.updatedAt === slept.updatedAt &&
    recordLaunchConfigForStatus(slept, { ...sent, agentType: sent.agent }) !== undefined &&
    // Only a client's command carries this check; main's own writes always stand.
    isBindingLive !== undefined &&
    !(ptyId && isBindingLive(sent.paneKey, ptyId))
  )
}

/** Stops the terminals (unless `recordOnly`) and records how to resume each agent; panes and bindings stay. */
export function sleep(
  model: WorkspaceLayoutModel,
  command: CommandOf<'sleep'>,
  { isBindingLive }: Pick<LayoutContext, 'isBindingLive'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const panes = workspacePanes(workspace)
  const keys = command.paneKeys && new Set(command.paneKeys)
  const targets = keys ? panes.filter((pane) => keys.has(pane.paneKey)) : panes
  const stopPtyIds = command.recordOnly
    ? []
    : targets.flatMap((pane) => workspace.leaves?.[pane.leafId]?.ptyId ?? [])
  const records = new Map<string, (typeof command.records)[number]>()
  for (const record of command.records) {
    if (!records.has(record.paneKey)) {
      records.set(record.paneKey, record)
    }
  }
  let leaves: Record<string, LayoutLeaf> | undefined
  for (const { paneKey, leafId } of targets) {
    const record = records.get(paneKey)
    const leaf = workspace.leaves?.[leafId]
    if (record && !repeatsSleptReport(leaf?.sleeping, leaf?.ptyId, record, isBindingLive)) {
      leaves ??= { ...workspace.leaves }
      const kept = omitStoredFields(leaves[leafId] ?? {}, ['sleeping', 'resume'])
      const stored = omitStoredFields(record, ['paneKey', 'tabId', 'worktreeId'])
      // A recordOnly capture of a running agent ('live'/'quit') is a resume record, not a sleep.
      const next = isPaneSleepRecord(stored) ? { sleeping: stored } : { resume: stored }
      leaves[leafId] = { ...kept, ...next }
    }
  }
  return applied(
    leaves ? withWorkspace(model, command.workspace, { ...workspace, leaves }) : model,
    { slept: targets.map((pane) => pane.paneKey) },
    { stopPtyIds }
  )
}

/** Start slept panes unless recordOnly; retain resume records so failed starts or host crashes can retry. */
export function wake(model: WorkspaceLayoutModel, command: CommandOf<'wake'>): Applied {
  let workspace = model.workspaces[command.workspace]!
  // A recordOnly wake drops either record (how a live one is cleared); a start wakes only slept panes.
  const woken = workspacePanes(workspace).filter((pane) => {
    const leaf = workspace.leaves?.[pane.leafId]
    return (
      (!command.paneKeys || command.paneKeys.includes(pane.paneKey)) &&
      (command.recordOnly ? hasResumeRecord(leaf) : leaf?.sleeping !== undefined)
    )
  })
  const paneKeys = woken.map((pane) => pane.paneKey)
  if (!command.recordOnly) {
    return applied(model, { woken: paneKeys }, { startPaneKeys: paneKeys })
  }
  for (const { leafId } of woken) {
    workspace = setLeaf(
      workspace,
      leafId,
      omitStoredFields(workspace.leaves![leafId]!, ['sleeping', 'resume'])
    )
  }
  return applied(withWorkspace(model, command.workspace, workspace), { woken: paneKeys })
}
