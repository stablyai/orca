// What a paired host really has, independently of the Hotel: the host's own terminal inventory (its
// `terminal.list`, with fresh PTY liveness) and whether each scripted agent's process is alive. The
// Hotel's residents for that host are read back from its own cards and compared exactly.
import { readFileSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { toHostSessionPaneKey } from '../../../../src/shared/workspace-layout/terminal-surface-id'
import { HOTEL, type HostAgent } from './hotel-e2e-helpers'

type HostRpc = { call: <T>(method: string, params: unknown) => Promise<{ result: T }> }
type Listed = {
  handle: string
  tabId: string
  leafId: string
  ptyId: string | null
  connected: boolean
  verdict?: string
  exitCause?: unknown
}

/** Where a host agent's pane is, by the host's own record (stable across a host restart). */
export type HostAgentPane = { agent: HostAgent; tabId: string; leafId: string }

export async function hostAgentPane(host: HostRpc, agent: HostAgent): Promise<HostAgentPane> {
  const listed = await host.call<{ terminals: Listed[] }>('terminal.list', {
    handles: [agent.terminal],
    includePreview: false
  })
  const terminal = listed.result.terminals.find((entry) => entry.handle === agent.terminal)
  if (!terminal) {
    throw new Error(`host does not list terminal ${agent.terminal}`)
  }
  return { agent, tabId: terminal.tabId, leafId: terminal.leafId }
}

/** The handle the host now gives a pane (a restarted host may reissue handles). */
export async function hostTerminalForPane(host: HostRpc, pane: HostAgentPane): Promise<string> {
  const listed = await host.call<{ terminals: Listed[] }>('terminal.list', {
    includePreview: false
  })
  const terminal = listed.result.terminals.find(
    (entry) => entry.tabId === pane.tabId && entry.leafId === pane.leafId
  )
  if (!terminal) {
    throw new Error(`host does not list pane ${pane.tabId}:${pane.leafId}`)
  }
  return terminal.handle
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The agent's own last report, as the Hotel state it claims. */
function reportedState(agent: HostAgent): string {
  const reports = [...readFileSync(agent.log, 'utf8').matchAll(/HOTEL_PROGRAM_REPORTED (\S+)/g)]
  const last = reports.at(-1)?.[1]
  return last === 'blocked' || last === 'waiting'
    ? 'needs-you'
    : last === 'done'
      ? 'idle'
      : 'working'
}

type HostAgentStatus = { isRunningAgent: boolean; status: 'working' | 'permission' | 'idle' | null }

/** The state the host itself vouches for: none when it recognises no agent there (a restarted host
 *  has lost what the pane's output told it, until the agent reports again). */
function hostVouchedState(status: HostAgentStatus): string {
  if (!status.isRunningAgent || status.status === null) {
    return 'unknown'
  }
  return status.status === 'permission' ? 'needs-you' : status.status
}

/**
 * The residents the Hotel should show for this host now: each scripted agent whose process is alive
 * in a pane the host lists with a live PTY, as `runtime:<env>|<tab>:<leaf>=<state>`, in the state the
 * host's own agent status vouches for (which, when it vouches at all, must be the agent's own last
 * report). An agent whose process has ended is not a resident, though its kept-open shell may live.
 */
export async function hostLiveTruth(
  host: HostRpc,
  environmentId: string,
  panes: readonly HostAgentPane[]
): Promise<{ expected: string[]; detail: string }> {
  const listed = await host.call<{ terminals: Listed[] }>('terminal.list', {
    requireFreshPtyLiveness: true,
    includePreview: false
  })
  const expected: string[] = []
  const detail: string[] = []
  for (const pane of panes) {
    const terminal = listed.result.terminals.find(
      (entry) => entry.tabId === pane.tabId && entry.leafId === pane.leafId
    )
    const alive = isProcessAlive(pane.agent.pid)
    // Live by the host's own summary: connected to a PTY that has not exited (the verdict field is
    // optional, and absent from this host's listing).
    const live =
      terminal !== undefined &&
      terminal.connected &&
      terminal.ptyId !== null &&
      !terminal.exitCause &&
      terminal.verdict !== 'exited' &&
      terminal.verdict !== 'unverifiable'
    const status = live
      ? (
          await host.call<{ agentStatus: HostAgentStatus }>('terminal.agentStatus', {
            terminal: terminal.handle
          })
        ).result.agentStatus
      : null
    detail.push(
      `${pane.tabId}:${pane.leafId} pid ${pane.agent.pid} process ${alive ? 'alive' : 'gone'}, host ${terminal ? `lists it (connected ${terminal.connected}, pty ${terminal.ptyId ?? 'none'}, verdict ${terminal.verdict ?? 'absent'}, agent ${status ? `${status.isRunningAgent ? 'running' : 'not recognised'} ${status.status ?? 'no status'}` : 'not asked'})` : 'does not list it'}, own last report ${reportedState(pane.agent)}`
    )
    if (live && alive && status) {
      const vouched = hostVouchedState(status)
      if (vouched !== 'unknown' && vouched !== reportedState(pane.agent)) {
        throw new Error(`host and agent disagree: ${detail.at(-1)}`)
      }
      expected.push(`runtime:${environmentId}|${pane.tabId}:${pane.leafId}=${vouched}`)
    } else if (status?.isRunningAgent) {
      throw new Error(`host reports an agent whose process is gone: ${detail.at(-1)}`)
    } else if (alive) {
      // A running agent in a pane its host does not hold live would be a contradiction. The
      // reverse is normal: terminals are created with keepOpen, so a shell outlives its agent.
      throw new Error(`agent alive but its host pane is not live: ${detail.at(-1)}`)
    }
  }
  return { expected: expected.sort(), detail: detail.join('; ') }
}

/** Every resident the Hotel shows on one computer, read from its own cards, in the same form. */
export async function hotelResidentsOn(page: Page, computer: string): Promise<string[]> {
  const hotel = page.locator(HOTEL)
  const filter = hotel.getByRole('combobox', { name: 'Computer' })
  if ((await filter.locator('option', { hasText: computer }).count()) === 0) {
    return []
  }
  await filter.selectOption({ label: computer })
  const count = Number(
    /(\d+)/.exec((await hotel.locator('[data-hotel-match-count]').textContent()) ?? '')?.[1] ?? 0
  )
  const search = page.getByRole('searchbox', { name: 'Find a resident' })
  const card = hotel.locator('[data-hotel-card]')
  const seen = new Set<string>()
  for (let i = 0; i < count; i += 1) {
    await search.press('Enter')
    await expect(card).toBeVisible()
    // The client mirrors a host pane under its own tab id; the app's own mapping names it as the
    // host does, so it can be compared with the host's inventory.
    const [hostId, paneKey] = ((await card.getAttribute('data-hotel-resident-pane')) ?? '|').split(
      '|'
    )
    seen.add(
      `${hostId}|${toHostSessionPaneKey(paneKey ?? '')}=${await card.getAttribute('data-hotel-resident-state')}`
    )
  }
  await card.getByRole('button', { name: 'Close details' }).click()
  await filter.selectOption('')
  return [...seen].sort()
}

/** The client's raw evidence for every agent row: what the Hotel was given, for diagnosing a mismatch. */
export async function clientAgentRowEvidence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const state = window.__store!.getState()
    const rows = Object.keys(state.unifiedTabsByWorktree).flatMap((worktreeId) =>
      state.agentStatusByPaneKey.projection.list(worktreeId).map((row) => {
        const entry = state.agentStatusByPaneKey.get(row.paneKey)
        return {
          worktreeId,
          paneKey: row.paneKey,
          rowState: row.state,
          rowSource: row.rowSource,
          startedAt: row.startedAt,
          entry: entry
            ? {
                state: entry.state,
                restoredUnconfirmed: entry.restoredUnconfirmed ?? null,
                updatedAt: entry.updatedAt,
                evidenceObservedAt: entry.evidenceObservedAt ?? null,
                terminalTitle: entry.terminalTitle ?? null
              }
            : null
        }
      })
    )
    return JSON.stringify({ now: Date.now(), rows }, null, 2)
  })
}
