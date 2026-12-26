// Check every live frame for model-rule breaches and changed identities, including transient breaches.
// Settled steps also compare disk rules/roundtrip, drawn/client/expected/restarted layouts, marker echo and unexpected remounts.

import type { Page } from '@stablyai/playwright-test'
import type { RuntimeClient } from '../../../src/cli/runtime/client'
import type { WorkspaceLayoutModel } from '../../../src/shared/workspace-layout/workspace-layout-model'
import {
  diffOracleLayouts,
  formatViolations,
  toOracleLayout,
  type OracleLayout
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-model'
import { checkWorkspaceLayoutModelRules } from '../../../src/shared/workspace-layout/invariants/workspace-layout-model-rules'
import { checkWorkspaceLayoutRules } from '../../../src/shared/workspace-layout/invariants/workspace-layout-rules'
import type { WorkspaceLayoutPartition } from '../../../src/shared/workspace-layout/invariants/workspace-layout-rule-types'
import {
  liveLayoutModels,
  type LiveLayoutFeed,
  type LiveWorkspace
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-feed'
import {
  compareClientToRuntime,
  compareDrawnToRuntime
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-compare'
import {
  readClientView,
  readDrawnLayout,
  type ClientView
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-views'
import {
  expectedDifferences,
  type ExpectedLayout
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-expected'
import { checkLayoutRoundTrip } from '../../../src/shared/workspace-layout/persistence/workspace-layout-round-trip-check'
import { checkPaneMarkers } from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-markers'
import {
  installRemountCounter,
  readRemountCounts
} from '../../e2e/layout/workspace-oracle/workspace-layout-oracle-watch'

export type OracleCheck =
  | 'rules'
  | 'view'
  | 'client'
  | 'expected'
  | 'restart'
  | 'marker'
  | 'remount'
  | 'roundTrip'
export type OracleFinding = {
  check: OracleCheck
  step: string
  details: string[]
  /** What each side held when the finding was recorded, for the report only. */
  evidence?: unknown
}

export type OracleTarget = {
  /** The window, when one is attached; a headless runtime has none. */
  page?: Page
  client: RuntimeClient
  /** The runtime's live layout; the same feed across retargets of one run. */
  feed: LiveLayoutFeed
  /** The saved profile, read once a step settles for the disk-format rules and the round trip. */
  readSavedPartitions: () => Promise<WorkspaceLayoutPartition[]>
  /** Worktrees whose client view is compared; the scenario's own worktrees. */
  worktreeIds: () => string[]
}

export type { ExpectedLayout }

const SETTLE_TIMEOUT_MS = Number(process.env.ORCA_LAYOUT_ORACLE_SETTLE_MS ?? 12_000)
// Views emit no convergence event; re-read after runtime frames until they agree.
const VIEW_CONVERGENCE_POLL_MS = 300
// Today's quiet window (three reads, ~600 ms): no frame across this many gaps between reads.
const QUIET_GAPS = 2

type ViewRead = { view: string[]; client: string[]; evidence: Record<string, unknown> }

function summarizeClientView(view: ClientView): unknown {
  return {
    worktreeId: view.worktreeId,
    error: view.error,
    publicationEpoch: view.tabs?.publicationEpoch,
    groups: view.tabs?.tabGroups?.map((group) => [group.id, group.tabOrder]),
    panes: view.tabs?.tabs.flatMap((tab) =>
      tab.type === 'terminal' ? [[tab.parentTabId, tab.leafId, tab.ptyId ?? null, tab.title]] : []
    ),
    terminals: view.terminals.map((terminal) => [
      terminal.tabId,
      terminal.leafId,
      terminal.ptyId,
      terminal.orphaned ?? false
    ])
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export type StepOptions = {
  /** The step may recreate existing panes' terminal views (relaunch, daemon restart). */
  allowRemount?: true
}

/** A model-rule breach line → the step label current when a frame first showed it. */
type FrameBreaches = Map<string, string>

export class LayoutOracle {
  readonly findings: OracleFinding[] = []
  private previousModels: WorkspaceLayoutModel[] | null = null
  private previousSaved: WorkspaceLayoutPartition[] | null = null
  private previousLayout: OracleLayout | null = null
  private snapshot: OracleLayout | null = null
  private remountBaseline: Record<string, number> = {}
  /** Terminal views created per pane in the current window, for the report (and a precondition). */
  readonly viewCreations: Record<string, number>[] = []
  private readonly frameBreaches: FrameBreaches = new Map()
  private label = 'start'

  constructor(private target: OracleTarget) {}

  /** The feed's frame callback: the model rules on every published frame. */
  checkFrame(feed: LiveLayoutFeed): void {
    for (const line of formatViolations(
      checkWorkspaceLayoutModelRules(liveLayoutModels(feed.entries()))
    )) {
      if (!this.frameBreaches.has(line)) {
        this.frameBreaches.set(line, this.label)
      }
    }
  }

  async start(): Promise<void> {
    if (this.target.page) {
      await installRemountCounter(this.target.page)
    }
  }

  /** Breaches first seen on a frame while `label` was current, marked as reported. */
  private takeFrameBreaches(label: string): string[] {
    const lines = [...this.frameBreaches]
      .filter(([, seenAt]) => seenAt === label)
      .map(([line]) => line)
    for (const line of lines) {
      this.frameBreaches.set(line, `${label} (reported)`)
    }
    return lines
  }

  /** After a relaunch: new window, new renderer, so remounts count from zero again. */
  async retarget(target: OracleTarget): Promise<void> {
    this.target = target
    this.remountBaseline = {}
    if (target.page) {
      await installRemountCounter(target.page)
    }
  }

  private record(check: OracleCheck, step: string, details: string[], evidence?: unknown): void {
    if (details.length > 0) {
      this.findings.push({ check, step, details: [...new Set(details)], evidence })
    }
  }

  private async readViews(entries: LiveWorkspace[]): Promise<ViewRead> {
    const { page, client } = this.target
    const clientViews = await Promise.all(
      this.target.worktreeIds().map((worktreeId) => readClientView(client, worktreeId))
    )
    // A pane keeps its binding after its terminal exits or sleeps; the window then draws none.
    const live = new Set(
      clientViews.flatMap((view) => view.terminals.flatMap((terminal) => terminal.ptyId ?? []))
    )
    const drawn = page ? await readDrawnLayout(page) : null
    const view = drawn ? compareDrawnToRuntime(entries, drawn, live) : []
    // Hidden workspaces draw no strip; only a shown workspace must (sleep deselects its workspace).
    if (drawn && drawn.strips.length === 0 && page && (await windowShowsWorkspace(page))) {
      view.push('the window draws no tab strip')
    }
    return {
      view,
      client: clientViews.flatMap((view) => compareClientToRuntime(entries, view)),
      evidence: { drawn, clients: clientViews.map(summarizeClientView) }
    }
  }

  // Wait for stable runtime layout and converged views; record only differences that outlive the wait.
  async step(
    label: string,
    expected: ExpectedLayout | null,
    options: StepOptions = {}
  ): Promise<OracleLayout> {
    const { feed } = this.target
    const deadline = Date.now() + SETTLE_TIMEOUT_MS
    let stableReads = 0
    let lastFrames = -1
    let entries: LiveWorkspace[] = []
    let differences: ViewRead = { view: [], client: [], evidence: {} }
    for (;;) {
      entries = feed.entries()
      differences = await this.readViews(entries)
      // Quiet only if no frame arrived since the previous read, including during the sleep.
      stableReads = feed.ready && feed.frames === lastFrames ? stableReads + 1 : 0
      lastFrames = feed.frames
      const agreed = differences.view.length === 0 && differences.client.length === 0
      if ((agreed && stableReads >= QUIET_GAPS) || Date.now() > deadline) {
        break
      }
      await sleep(VIEW_CONVERGENCE_POLL_MS)
    }
    if (!feed.ready) {
      this.record('rules', label, [
        `no live layout: ${feed.error ?? 'the stream sent no snapshot'}`
      ])
    }
    const models = liveLayoutModels(entries)
    const settled = formatViolations(
      checkWorkspaceLayoutModelRules(models, this.previousModels ?? undefined)
    )
    const saved = await this.target.readSavedPartitions()
    const savedLines = formatViolations(
      checkWorkspaceLayoutRules(saved, this.previousSaved ?? undefined)
    ).map((line) => line.replace(': ', ': saved profile: '))
    this.record('rules', label, [...settled, ...savedLines])
    this.record(
      'roundTrip',
      label,
      saved.flatMap(({ hostId, session }) =>
        checkLayoutRoundTrip(hostId, session).findings.map(
          (finding) => `${hostId} ${JSON.stringify(finding)}`
        )
      )
    )
    this.record(
      'rules',
      `${label} (transient)`,
      this.takeFrameBreaches(this.label).filter((line) => !settled.includes(line))
    )
    this.label = label
    const layout = toOracleLayout(entries)
    const evidence = { runtime: layout, ...differences.evidence }
    this.record('view', label, differences.view, evidence)
    this.record('client', label, differences.client, evidence)
    if (expected) {
      this.record(
        'expected',
        label,
        expectedDifferences(layout, expected, this.previousLayout),
        evidence
      )
    }
    await this.checkRemounts(label, options)
    this.previousModels = models
    this.previousSaved = saved
    this.previousLayout = layout
    return layout
  }

  private async checkRemounts(label: string, options: StepOptions): Promise<void> {
    const { page } = this.target
    if (!page) {
      return
    }
    const counts = await readRemountCounts(page)
    const remounted = Object.entries(counts).filter(
      ([leafId, count]) =>
        (this.remountBaseline[leafId] ?? 0) > 0 && count > this.remountBaseline[leafId]!
    )
    if (!options.allowRemount) {
      this.record(
        'remount',
        label,
        remounted.map(
          ([leafId, count]) => `pane ${leafId}'s terminal view was created ${count} times`
        )
      )
    }
    this.remountBaseline = counts
    this.viewCreations.push(counts)
  }

  rememberForRestart(layout: OracleLayout): void {
    this.snapshot = layout
  }

  compareRestart(
    label: string,
    layout: OracleLayout,
    options: { maskPtyIds?: boolean } = {}
  ): void {
    if (!this.snapshot) {
      throw new Error('compareRestart called before rememberForRestart')
    }
    // No empty passes: an empty layout before the restart proves nothing about the restart.
    if (Object.keys(this.snapshot).length === 0) {
      this.record('restart', label, ['the layout before the restart was empty'])
      return
    }
    this.record(
      'restart',
      label,
      diffOracleLayouts(this.snapshot, layout, { ...options, label: 'after restart' })
    )
  }

  async checkMarkers(label: string, worktreeId: string): Promise<void> {
    const { page, client } = this.target
    if (page) {
      this.record('marker', label, await checkPaneMarkers(page, client, worktreeId))
    }
  }
}

function windowShowsWorkspace(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const state = window.__store?.getState()
    return Boolean(state?.activeWorktreeId) && state?.activeView === 'terminal'
  })
}
